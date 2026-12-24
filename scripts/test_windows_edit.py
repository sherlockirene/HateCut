"""Exercise installed tools only, without an external model or media runtime."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def exercise(cli, demo, folder):
    source = folder / "访谈 录音.flac"
    shutil.copyfile(demo, source)
    original = hashlib.sha256(source.read_bytes()).digest()
    env = dict(os.environ, PODCAST_SPEECH_CONFIG=str(folder / "missing.json"))
    if os.name == "nt":
        env["PATH"] = str(Path(os.environ["SYSTEMROOT"]) / "System32")
    prefix = [str(cli)]

    def run(*args, failure=None):
        proc = subprocess.run([*prefix, *args], env=env, cwd=folder, stdout=subprocess.PIPE,
                              timeout=90)
        reply = json.loads(proc.stdout)
        if failure:
            assert proc.returncode == 1 and reply["error"]["code"] == failure, reply
            return
        assert proc.returncode == 0 and reply["ok"], reply
        return reply["result"]

    created = run("project", "from-audio", "--input", source, "--output", folder,
                  "--name", "中文 工程")
    assert created["state"] == "missingModels", created
    if os.name == "nt":
        assert "模型与组件" not in created["detail"], created
    prefix.extend(["--project", created["path"]])
    subtitle = folder / "句子.srt"
    subtitle.write_text("1\n00:00:01,000 --> 00:00:03,000\n测试整句恢复\n", encoding="utf-8")
    run("track", "import-srt", "--asset", "asset-1", "--stream", "0", "--input", subtitle)

    def document():
        return run("timeline", "document")

    def edit(doc, operation, failure=None):
        path = folder / "操作.json"
        path.write_text(json.dumps(operation), encoding="utf-8")
        run("timeline", "edit", "--base-revision", str(doc["revision"]), "--input", path,
            failure=failure)

    samples = run("timeline", "read")["sampleCount"]
    before = document()
    edit(before, {"op": "delete_ranges", "ranges": [{"start": 48000, "end": 144000}]})
    deleted = document()
    cut, = [row["deleteId"] for row in deleted["editTraces"] if row["kind"] == "delete"]
    edit(deleted, {"op": "restore_delete", "deleteId": cut, "selection": {"start": 1, "end": 3}},
         failure="DELETE_RESTORE_ALIGNMENT_REQUIRED")
    assert document() == deleted
    edit(deleted, {"op": "restore_delete_audio", "deleteId": cut,
                   "range": {"start": 24000, "end": 72000}})
    restored = document()
    assert restored["revision"] > deleted["revision"]
    assert run("timeline", "read")["sampleCount"] == samples - 48000
    for command in ("preview", "export"):
        out = folder / (command + ".wav")
        limits = ["--start-us", "0", "--end-us", "4000000"] if command == "preview" else []
        run("timeline", command, "--base-revision", str(restored["revision"]), *limits, "--output", out)
        assert out.stat().st_size > 80
    assert hashlib.sha256(source.read_bytes()).digest() == original


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="安装验证 ") as tmp:
        exercise(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), Path(tmp))
