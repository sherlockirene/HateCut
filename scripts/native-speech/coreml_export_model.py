"""Export a new Core ML model only from the existing pinned ModelScope release."""

import argparse
from hashlib import file_digest
import json
import math
from pathlib import Path
import subprocess
import sys
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
MODEL_INPUT = HERE / "production-models.lock.json"


def sha(path: Path):
    with path.open("rb") as f:
        return file_digest(f, "sha256").hexdigest()


def verify_source(root, lock):
    for name, expected in lock["files"].items():
        file = root / name
        if file.is_symlink() or file.stat().st_size != expected["bytes"] or sha(file) != expected["sha256"]:
            raise ValueError(f"publisher pin mismatch: {name}")
    if "license: Apache License 2.0" not in (root / "README.md").read_text().splitlines():
        raise ValueError("pinned release is not labelled Apache 2.0")


def exactly(raw, before, after):
    if raw.count(before) != 1:
        raise ValueError("ANE code patch no longer matches pinned source")
    return raw.replace(before, after)


def vendor_sources(folder, pin):
    folder.mkdir()
    (folder / "__init__.py").write_text("")
    for name, digest in pin["files"].items():
        url = f"https://raw.githubusercontent.com/{pin['owner']}/{pin['repository']}/{pin['revision']}/"
        suffix = name if name == "LICENSE" else f"sensevoice_ane/{name}"
        with urlopen(url + suffix, timeout=30) as response:
            if response.geturl() != url + suffix:
                raise ValueError("unexpected converter source redirect")
            raw = response.read(50_001)
        target = folder / name
        target.write_bytes(raw)
        if len(raw) > 50_000 or sha(target) != digest:
            raise ValueError(f"converter pin mismatch: {name}")
    # Apply length masks in both attention branches. The upstream demo pads
    # buckets without masking, changing valid tokens at the ownership boundary.
    path = folder / "layers.py"
    s = path.read_text()
    before = """        mean = x.mean(dim=1, keepdim=True)
        var = (x - mean).pow(2).mean(dim=1, keepdim=True)
        x_norm = (x - mean) * torch.rsqrt(var + self.eps)
        return x_norm * self.weight[None, :, None, None] + self.bias[None, :, None, None]"""
    after = """        # Use the native layer_norm operator instead of manual FP16 reductions.
        c = x.transpose(1, 3)
        return F.layer_norm(c, (self.weight.size(0),), self.weight, self.bias, self.eps).transpose(1, 3)"""
    s = exactly(s, before, after)
    for note in (
        "\n        # x: (B, C_in, 1, S)\n\n",
        "\n        # x: (B, C_in, 1, S)\n        residual",
    ):
        s = exactly(s, "def forward(self, x: torch.Tensor) -> torch.Tensor:" + note,
                    "def forward(self, x: torch.Tensor, valid: torch.Tensor) -> torch.Tensor:" + note)
    s = exactly(s, "self._forward_fsmn(v)", "self._forward_fsmn(v * valid) * valid")
    s = exactly(s, "attn_weights = [aw.softmax(dim=1) for aw in mh_qk]",
                "bias = (1.0 - valid.transpose(1, 3)) * -10000.0\n        attn_weights = [(aw + bias).softmax(dim=1) for aw in mh_qk]")
    s = exactly(s, "x = self.self_attn(x)", "x = self.self_attn(x, valid)")
    s = exactly(s, "self.feed_forward = PositionwiseFeedForwardANE(size, d_ff)",
                "self.feed_forward = PositionwiseFeedForwardANE(size, d_ff)\n        self.output_scale = 1.0")
    s = exactly(s, "x = self.feed_forward(x)\n        x = residual + x",
                "x = self.feed_forward(x)\n        x = residual * self.output_scale + x")
    path.write_text(s)
    path = folder / "model_ane.py"
    s = exactly(path.read_text(), "def forward(self, x: torch.Tensor) -> torch.Tensor:",
                "def forward(self, x: torch.Tensor, valid: torch.Tensor) -> torch.Tensor:")
    if s.count("x = layer(x)") != 3:
        raise ValueError("unexpected SANM stack")
    path.write_text(s.replace("x = layer(x)", "x = layer(x, valid)"))


def build(source, out, pin, encoder_weight_only=False):
    import coremltools as ct
    import numpy as np
    import torch
    from torch import nn

    torch.manual_seed(20261217)
    torch.set_num_threads(4)
    vendor_sources(out / "ane_layout", pin["layoutCode"])
    sys.path.insert(0, str(out))
    from ane_layout.model_ane import SenseVoiceEncoderANE
    from ane_layout.weight_loader import load_weights

    if not encoder_weight_only:
        from coreml_frontend import Frontend

        frontend = Frontend(source / "am.mvn").eval()
        with torch.inference_mode():
            front_trace = torch.jit.trace(frontend, torch.zeros(1, 16000))
        front = ct.convert(front_trace, convert_to="mlprogram", inputs=[
            ct.TensorType(name="waveform", dtype=np.float32, shape=(1, ct.RangeDim(3200, 448000, default=16000))),
        ], outputs=[ct.TensorType(name="features", dtype=np.float32)], compute_units=ct.ComputeUnit.CPU_ONLY,
            minimum_deployment_target=ct.target.macOS14, compute_precision=ct.precision.FLOAT32)
        front.save(out / "SenseVoicePreprocessor.mlpackage")
        print("Converted publisher CMVN and standard fbank/LFR to a CPU MLProgram.", flush=True)

    encoder = SenseVoiceEncoderANE()
    embeddings = out / "queries.npz"
    load_weights(encoder, source / "model.pt", save_embeddings=embeddings)
    # The final standard SANM FFN alone reaches >65,504 in the public
    # 12/28s fixtures. Scale both branches before the next LayerNorm:
    # LN(k*x, k²*epsilon) = LN(x, epsilon), for positive k.
    if len(encoder.encoders) != 49 or pin["stabilization"]["encoderLayer"] != 48:
        raise ValueError("unexpected final pre-normalization layer")
    scale = float(pin["stabilization"]["scale"])
    final_layer = encoder.encoders[-1]
    final_layer.output_scale = scale
    with torch.no_grad():
        final_layer.feed_forward.w_2.weight.mul_(scale)
        final_layer.feed_forward.w_2.bias.mul_(scale)
    encoder.after_norm.eps *= scale ** 2
    with np.load(embeddings, allow_pickle=False) as data:
        embed = torch.from_numpy(data["embeddings"].copy())
    if embed.shape[0] < 16 or embed.shape[1] != 560 or not embed.isfinite().all():
        raise ValueError("unexpected publisher embedding table")

    class Encode(nn.Module):
        def __init__(self):
            super().__init__()
            self.encoder = encoder
            self.register_buffer("queries", embed)
            steps = torch.arange(1, 517, dtype=torch.float32)[:, None]
            periods = torch.exp(torch.arange(280, dtype=torch.float32) * (-math.log(10000) / 279))
            pos = steps * periods[None, :]
            self.register_buffer("position", torch.cat((pos.sin(), pos.cos()), dim=1)[None,:,:])
            self.register_buffer("steps", torch.arange(516, dtype=torch.int32)[None,None,None,:])
            self.register_buffer("special", torch.tensor([1,2], dtype=torch.int32))

        def forward(self, speech, speech_lengths, language, textnorm):
            ids = torch.cat((language, self.special, textnorm))
            q = self.queries.index_select(0, ids)[None,:,:]
            x = torch.cat((q, speech), dim=1)
            frames = x.size(1)
            mask = (self.steps[:,:,:,:frames] < (speech_lengths.reshape(1,1,1,1) + 4)).to(x.dtype)
            x = x * math.sqrt(512) + self.position[:,:frames,:]
            logits = self.encoder(x.transpose(1,2).unsqueeze(2) * mask, mask)
            return logits.squeeze(2).transpose(1,2).contiguous()

    module = Encode().eval()
    with torch.inference_mode():
        trace = torch.jit.trace(module, (torch.zeros(1,128,560), torch.tensor([100], dtype=torch.int32),
                                         torch.tensor([3], dtype=torch.int32), torch.tensor([15], dtype=torch.int32)))
    precise_norms = set()

    def reduced_precision(op):
        # Keep only the final explicitly compensated normalization's tiny
        # epsilon in float32, while preserving half precision in the rest.
        if op.op_type == "layer_norm" and float(op.epsilon.val) < 1e-6:
            precise_norms.add(op.name)
            return False
        return True

    model = ct.convert(trace, convert_to="mlprogram", inputs=[
      ct.TensorType(name="speech", dtype=np.float32, shape=ct.EnumeratedShapes([(1, k, 560) for k in pin["frames"]])),
      *[ct.TensorType(name=n, dtype=np.int32, shape=(1,)) for n in ("speech_lengths", "language", "textnorm")],
    ], outputs=[ct.TensorType(name="ctc_logits", dtype=np.float16)],
        compute_units=ct.ComputeUnit.CPU_AND_NE, minimum_deployment_target=ct.target.macOS14,
        compute_precision=ct.transform.FP16ComputePrecision(op_selector=reduced_precision))
    if len(precise_norms) != 1:
        raise ValueError("one compensated normalization must remain in float32")
    compression = ct.optimize.coreml.OptimizationConfig(global_config=ct.optimize.coreml.OpLinearQuantizerConfig(
        mode="linear_symmetric", dtype="int8", granularity="per_channel", weight_threshold=1024))
    optimized = ct.optimize.coreml.linear_quantize_weights(model, config=compression)
    # Flexible Core ML compilation can give incorrect results for nonmax
    # buckets. Give each width its own static function and let Apple dedupe
    # the common weights. Never export the enumerated function as a fallback.
    functions = {
        "main" if width == pin["frames"][0] else f"encode_{width}":
        {"speech": (1, width, 560), "speech_lengths": (1,), "language": (1,), "textnorm": (1,)}
        for width in pin["frames"]
    }
    ct.models.utils.materialize_dynamic_shape_mlmodel(
        optimized, functions, str(out / "SenseVoiceSmall_int8.mlpackage"))
    print("Converted three static SANM encoder functions with shared INT8 weights.", flush=True)
    if encoder_weight_only:
        name = "SenseVoiceSmall_int8"
        subprocess.run(["/usr/bin/xcrun", "coremlcompiler", "compile", str(out / f"{name}.mlpackage"),
                        str(out)], check=True)
        return out / f"{name}.mlmodelc/weights/weight.bin"

    import sentencepiece as sp

    processor = sp.SentencePieceProcessor(model_file=str(source / "chn_jpn_yue_eng_ko_spectok.bpe.model"))
    assert processor.get_piece_size() == pin["vocabSize"]
    data = [processor.id_to_piece(i) for i in range(processor.get_piece_size())]
    (out / "vocab.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",",":")) + "\n")
    for name in ("SenseVoicePreprocessor", "SenseVoiceSmall_int8"):
        subprocess.run(["/usr/bin/xcrun", "coremlcompiler", "compile", str(out / f"{name}.mlpackage"), str(out)], check=True)
    # Reproducible provenance is about re-building from exact source and compiler
    # versions; do not claim cross-SDK .mlmodelc bytes are identical.
    (out / "provenance.json").write_text(json.dumps({
      "source": json.loads(MODEL_INPUT.read_text())["sensevoice"], "layout": pin, "torch": torch.__version__,
      "coremltools": ct.__version__, "sdk": subprocess.check_output(["/usr/bin/xcrun","--sdk","macosx","--show-sdk-version"],text=True).strip()
    }, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path, help="exact verified ModelScope checkpoint folder")
    parser.add_argument("out", type=Path, help="new scratch-only output directory")
    args = parser.parse_args()
    verify_source(args.source, json.loads(MODEL_INPUT.read_text())["sensevoice"])
    args.out.mkdir(mode=0o700)
    build(args.source.resolve(), args.out.resolve(), json.loads((HERE / "coreml/provenance.json").read_text()))
