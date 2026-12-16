"""Independently export the published Apache-2.0 inputs; never read app or user data."""
from concurrent.futures import ThreadPoolExecutor
import gzip
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlencode

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
LOCK = HERE / "production-models.lock.json"
ARCHIVES = {"sensevoice": ("speech-model.int8.onnx.gz", "speech-tokens.txt.gz"),
            "punctuate": ("punctuate-punc.onnx.gz",), "align": ("speech-align.onnx.gz",)}
MODELSCOPE = "https://www.modelscope.cn/api/v1/models/"


def sha(path):
    with path.open("rb") as data:
        return file_digest(data, "sha256").hexdigest()


CHUNK = 8 * 1024 * 1024


def request(url, path, budget, *, start=None, end=None, size=None):
    args = ["/usr/bin/curl", "-q", "--proto", "=https", "--proto-redir", "=https", "-fLsS",
            "--max-redirs", "4", "--connect-timeout", "12", "--max-time", "45",
            "--retry", "3", "--retry-all-errors", "--retry-max-time", "120",
            "--max-filesize", str(budget), "-o", path]
    if start is not None:
        args += ["--range", f"{start}-{end}", "-w", "%{http_code} %{size_download} %header{content-range}"]
    response = subprocess.check_output([*args, url], env={"PATH": "/usr/bin:/bin"}).decode().strip()
    if start is not None:
        assert response == f"206 {budget} bytes {start}-{end}/{size}", "unexpected official range"
        assert path.stat().st_size == budget, "incomplete model range"


def fetch(url, path, check):
    budget = check.get("bytes", 64 * 1024)
    if budget <= CHUNK:
        request(url,path,budget)
    else:
        # Large responses may be closed by the CDN mid-stream. Fetch bounded
        # independent pieces and require the exact whole publisher SHA afterwards.
        with TemporaryDirectory(dir=path.parent, prefix=".download.") as tmp:
            def part(start):
                end = min(budget, start + CHUNK) - 1
                file = Path(tmp) / str(start)
                request(url,file,end-start+1,start=start,end=end,size=budget)
                return file

            with ThreadPoolExecutor(max_workers=4) as pool, path.open("xb") as out:
                for file in pool.map(part,range(0,budget,CHUNK)):
                    with file.open("rb") as content:
                        shutil.copyfileobj(content,out)
                    file.unlink()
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


def build_alignment(_config, source, work):
    assert source == work / "fa-zh"
    subprocess.run([sys.executable, HERE / "export.py"], cwd=work, check=True,
                   env={**os.environ, "S": str(work)})
    graph = work / "align.onnx"
    subprocess.run([sys.executable, HERE / "verify-align-export.py", graph,
                    ROOT / "src-tauri/resources/intro-demo"], check=True)
    return [graph]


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


def archive(payload, name, destination):
    path = destination / name
    with payload.open("rb") as content, path.open("xb") as output, \
            gzip.GzipFile(filename="", mode="wb", compresslevel=1, fileobj=output, mtime=0) as zipped:
        shutil.copyfileobj(content, zipped)
    return {"archive": name, "packed": path.stat().st_size, "packedSha256": sha(path)}


def main(role, output, bundles=None):
    config = json.loads(LOCK.read_text())[role]
    record = {"role": role, "license": "Apache-2.0", "provenance": config, "outputs": []}
    with TemporaryDirectory(dir=os.getenv("RUNNER_TEMP"), prefix="hatecut-production-model.") as tmp:
        work = Path(tmp).resolve()
        source = work / ("fa-zh" if role == "align" else "publisher")
        acquire(config, source)
        converter = {"sensevoice": build_asr, "punctuate": build_punctuation, "align": build_alignment}[role]
        outputs = converter(config, source, work)
        if role != "align":
            verify(role, outputs)
        if bundles:
            bundles.mkdir(mode=0o700)
        for payload, name in zip(outputs, ARCHIVES[role], strict=True):
            info = {"name": payload.name, "size": payload.stat().st_size, "sha256": sha(payload)}
            if bundles:
                info.update(archive(payload, name, bundles))
            record["outputs"].append(info)
    output.write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n")
    print(output.read_text(), flush=True)


if __name__ == "__main__":
    role, output, *stage = sys.argv[1:]
    assert role in ARCHIVES and len(stage) <= 1
    main(role, Path(output), Path(stage[0]) if stage else None)
