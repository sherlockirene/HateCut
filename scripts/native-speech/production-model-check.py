"""Independently export the published Apache-2.0 inputs; never read app or user data."""
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlencode

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
LOCK = HERE / "production-models.lock.json"
MODELSCOPE = "https://www.modelscope.cn/api/v1/models/"


def sha(path):
    with path.open("rb") as data:
        return file_digest(data, "sha256").hexdigest()


def fetch(url, path, check, max_time=420):
    budget = check.get("bytes", 64 * 1024)
    subprocess.run(
        ["/usr/bin/curl", "-q", "--proto", "=https", "--proto-redir", "=https", "-fLsS",
         "--max-redirs", "4", "--connect-timeout", "12", "--max-time", str(max_time),
         "--retry", "3", "--max-filesize", str(budget), url, "-o", path],
        check=True, env={"PATH": "/usr/bin:/bin"},
    )
    size = path.stat().st_size
    assert 0 < size <= budget and (not check.get("bytes") or size == budget)
    assert sha(path) == check["sha256"], f"Unexpected source digest: {path.name}"


def acquire(config, folder):
    assert re.fullmatch(r"iic/[A-Za-z0-9_-]+", config["model"])
    assert re.fullmatch(r"[0-9a-z.]+", config["revision"])
    folder.mkdir()
    base = MODELSCOPE + config["model"] + "/repo?"
    for name, record in config["files"].items():
        assert re.fullmatch(r"[A-Za-z0-9_.-]+", name) and name not in (".", "..")
        fetch(base + urlencode({"Revision": config["revision"], "FilePath": name}),
              folder / name, record)
        if name == "README.md":
            assert "license: Apache License 2.0" in (folder / name).read_text().splitlines()
        print(f"Verified publisher input {name}: {record['bytes']} bytes {record['sha256']}", flush=True)


def build_asr(config, source, work):
    # Run the pinned Apache-licensed exporter with only its local source loader changed.
    # Never call the original from_pretrained path (it enables trust_remote_code).
    file = work / "export-sherpa.py"
    script = config["exporter"]
    fetch(script["url"], file, script)
    code = file.read_text()
    find = 'SenseVoiceSmall.from_pretrained(\n        model="iic/SenseVoiceSmall", device="cpu"\n    )'
    assert code.count(find) == 1 and code.count("from model import SenseVoiceSmall") == 1
    code = code.replace("from model import SenseVoiceSmall", "from funasr import AutoModel")
    code = code.replace(find, 'AutoModel.build_model(model=os.environ["HATECUT_MODEL_INPUT"], '
                        'device="cpu", ncpu=4, trust_remote_code=False, disable_update=True)')
    file.write_text(code)
    subprocess.run([sys.executable, file], cwd=work, check=True,
                   env={**os.environ, "HATECUT_MODEL_INPUT": str(source)})
    return [work / "model.int8.onnx", work / "tokens.txt"]


def build_punctuation(config, source, work):
    import onnx
    import torch
    import yaml
    from funasr import AutoModel
    from onnxruntime.quantization import QuantType, quantize_dynamic

    torch.manual_seed(20260717)
    torch.set_num_threads(4)
    task = AutoModel(model=str(source), device="cpu", ncpu=4,
                     trust_remote_code=False, disable_update=True)
    exported = Path(task.export(type="onnx", quantize=False)).resolve()
    assert exported.is_relative_to(work)
    model = onnx.load(exported / "model.onnx", load_external_data=False)
    tokens = json.loads((source / "tokens.json").read_text())
    spec = yaml.safe_load((source / "config.yaml").read_text())
    assert len(tokens) == 272727
    onnx.helper.set_model_props(model, {
        "tokens": "|".join(tokens), "punctuations": "|".join(spec["model_conf"]["punc_list"]),
        "model_type": "ct_transformer", "version": "1", "model_author": "iic",
        "vocab_size": str(len(tokens)), "unk_symbol": spec["tokenizer_conf"]["unk_symbol"],
        "comment": config["model"], "url": "https://modelscope.cn/models/" + config["model"],
    })
    full = work / "punc-fp32.onnx"
    onnx.save(model, full)
    dest = work / "punc.onnx"
    quantize_dynamic(model_input=full, model_output=dest, weight_type=QuantType.QUInt8)
    return [dest]


def verify(role, outputs):
    import numpy as np
    import onnx
    import onnxruntime as ort
    import soundfile
    from scipy.signal import resample_poly
    import sherpa_onnx

    model = outputs[0]
    graph = onnx.load(model, load_external_data=False)
    assert not any(x.data_location == onnx.TensorProto.EXTERNAL for x in graph.graph.initializer)
    onnx.checker.check_model(graph)
    session = ort.InferenceSession(str(model), providers=["CPUExecutionProvider"])
    if role == "sensevoice":
        assert [x.name for x in session.get_inputs()] == ["x", "x_length", "language", "text_norm"]
        voice = ROOT / "src-tauri/resources/intro-demo/recording.flac"
        assert sha(voice) == "559f34d40b5fb3e4aa1144a6ed1ec8a6b704e171ea4b0614ec08e8f68793d432"
        audio, rate = soundfile.read(voice, frames=9 * 48000, dtype="float32")
        assert rate == 48000 and audio.ndim == 1
        recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(model), tokens=str(outputs[1]), num_threads=2, use_itn=True, language="zh",
        )
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, resample_poly(audio, 1, 3).astype(np.float32))
        recognizer.decode_stream(stream)
        assert len(re.findall(r"[\u3400-\u9fff]", stream.result.text)) >= 8
    else:
        assert [x.name for x in session.get_inputs()] == ["inputs", "text_lengths"]
        cfg = sherpa_onnx.OfflinePunctuationConfig(
            model=sherpa_onnx.OfflinePunctuationModelConfig(ct_transformer=str(model), num_threads=2),
        )
        text = sherpa_onnx.OfflinePunctuation(cfg).add_punctuation("大家好欢迎来到我们的节目今天我们聊一聊声音")
        assert "大家好" in text and re.search(r"[，。？、！]", text), "punctuation was not applied"
    print(f"Synthetic Mandarin {role} verified through ONNX Runtime and sherpa-onnx native CPU.", flush=True)


def main(role, output):
    config = json.loads(LOCK.read_text())[role]
    record = {"role": role, "license": "Apache-2.0", "provenance": config, "outputs": []}
    with TemporaryDirectory(dir=os.getenv("RUNNER_TEMP"), prefix="hatecut-production-model.") as tmp:
        work = Path(tmp).resolve()
        source = work / "publisher"
        acquire(config, source)
        outputs = (build_asr if role == "sensevoice" else build_punctuation)(config, source, work)
        verify(role, outputs)
        for payload in outputs:
            record["outputs"].append({"name": payload.name, "size": payload.stat().st_size,
                                      "sha256": sha(payload)})
    output.write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n")
    print(output.read_text(), flush=True)


if __name__ == "__main__":
    role, output = sys.argv[1:]
    assert role in ("sensevoice", "punctuate")
    main(role, Path(output))
