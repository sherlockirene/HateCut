"""Opt-in CPU transcription. Run with 64-bit Python 3.11 or 3.12."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import venv


HERE = Path(__file__).resolve().parent


def extract(archive, weights):
    lock = json.loads((HERE / "native-speech/inputs.lock.json").read_bytes())["onHold"]["sensevoice"]
    if not archive.exists():
        archive.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=archive.parent) as tmp:
            part = Path(tmp) / "model"
            with urllib.request.urlopen(lock["url"], timeout=90) as src, part.open("wb") as dest:
                shutil.copyfileobj(src, dest)
            part.replace(archive)
    with archive.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != lock["sha256"]:
            raise SystemExit(f"模型校验失败，请移走 {archive} 后重试。")
        src.seek(0)
        wanted = {"model.int8.onnx", "tokens.txt"}
        with tarfile.open(fileobj=src, mode="r|bz2") as bundle:
            for member in bundle:
                name = Path(member.name).name
                if name in wanted and member.isfile():
                    with bundle.extractfile(member) as source, (weights / name).open("xb") as out:
                        shutil.copyfileobj(source, out)
                    wanted.remove(name)
        if wanted:
            raise SystemExit(f"模型缺少 {wanted}")


def setup(root, output, archive):
    if output.exists():
        raise SystemExit(f"已有配置，未覆盖 {output}")
    root.mkdir(parents=True, exist_ok=True)
    runtime = Path(tempfile.mkdtemp(prefix="sensevoice-", dir=root))
    try:
        extract(archive, runtime)
        for name in ("configure-speech.py", "speech-worker.py", "sensevoice_provider.py"):
            shutil.copyfile(HERE / name, runtime / name)
        venv.create(runtime / "env", with_pip=True)
        python = runtime / "env" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        subprocess.run([python, "-m", "pip", "install", "--only-binary=:all:",
                        "numpy==1.26.4", "sherpa-onnx==1.13.4"], check=True)
        profile = runpy.run_path(str(runtime / "configure-speech.py"))["profile"]
        asr = profile(python, runtime, "transcribe", "sherpa-onnx", "model.int8.onnx", "sensevoice")
        subprocess.run([python, *asr["args"]], stdin=subprocess.DEVNULL, check=True, timeout=120)
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("x", encoding="utf-8") as dest:
            json.dump({"asrOnly": True, "transcribe": asr}, dest, ensure_ascii=False, indent=2)
    except BaseException:
        shutil.rmtree(runtime, ignore_errors=True)
        raise
    print(f"已启用本地转写，请重新启动 HateCut。配置文件 {output}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--archive", type=Path)
    args = parser.parse_args()
    if sys.version_info[:2] not in ((3, 11), (3, 12)) or sys.maxsize < 2**32:
        parser.error("需要 64 位 Python 3.11 或 3.12")
    root = args.root or Path(os.environ["LOCALAPPDATA"]) / "HateCut/speech"
    output = args.output or runpy.run_path(str(HERE / "configure-speech.py"))["default_path"]()
    setup(root.absolute(), output, args.archive or root / "sensevoice-20240717.tar.bz2")
