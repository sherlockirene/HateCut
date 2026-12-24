"""Check the installed CLI's normal speech queue against the Mandarin demo."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def check(cli, source, config, ffmpeg):
    with tempfile.TemporaryDirectory(prefix="本地 转写 ") as tmp:
        folder = Path(tmp)
        audio = folder / "欢迎 收听.wav"
        subprocess.run([ffmpeg, "-v", "error", "-i", source, "-t", "9", "-ar", "16000",
                        "-ac", "1", audio], check=True)
        command = [cli]
        env = dict(os.environ, XDG_CONFIG_HOME=str(folder))
        env.pop("PODCAST_SPEECH_CONFIG", None)
        default = folder / "podcast-desktop/speech.json"
        default.parent.mkdir()
        default.write_bytes(Path(config).read_bytes())

        if os.name == "nt":
            native = Path(cli).parent / "PodcastSpeech" / "podcast-speech.exe"
            assert Path(json.loads(default.read_bytes())["transcribe"]["program"]).samefile(native)
            env["PATH"] = str(Path(os.environ["SYSTEMROOT"]) / "System32")
            for key in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV"):
                env.pop(key, None)

            model = json.loads(default.read_bytes())["transcribe"]["args"][1]
            probe = subprocess.run([native, "transcribe", model], input=b'bad-json\n{"op":"align"}\n',
                                   env=env, stdout=subprocess.PIPE, timeout=60, check=True)
            replies = [json.loads(line) for line in probe.stdout.splitlines()]
            assert len(replies) == 2 and all("error" in row for row in replies), replies

        def run(*args):
            proc = subprocess.run(command + list(args), env=env, stdout=subprocess.PIPE,
                                  timeout=120, cwd=folder)
            result = json.loads(proc.stdout)
            assert proc.returncode == 0 and result["ok"], result
            return result["result"]

        created = run("project", "from-audio", "--input", audio, "--output", folder)
        assert created["state"] == "queued", created
        command.extend(["--project", created["path"]])
        invalid = folder / "incomplete.json"
        invalid.write_text(json.dumps({"transcribe": json.loads(default.read_bytes())["transcribe"]}),
                           encoding="utf-8")
        failed = subprocess.run(command + ["speech", "run"], cwd=folder, stdout=subprocess.PIPE,
                                env=dict(env, PODCAST_SPEECH_CONFIG=str(invalid)), timeout=30)
        assert failed.returncode == 1 and json.loads(failed.stdout)["error"]["code"] == "SPEECH_CONFIG"
        if os.name != "nt":
            # Managed hosts mark jobs failed on configuration errors.
            run("speech", "retry-failed", "--asset", "asset-1", "--stream", "0")
        assert run("speech", "status")[0]["queued"]
        run("speech", "run")
        status = run("speech", "status")[0]
        assert status["transcription"]["done"] and not status["failed"], status
        assert not status["queued"], status
        words = run("timeline", "document")["words"]
        text = "".join(w["text"] for w in words)
        assert "欢迎" in text and "声音" in text, text
        assert not any(w.get("characterTimed") for w in words)
        run("speech", "prepare")
        assert run("speech", "status")[0] == status
        assert run("timeline", "document")["words"] == words
        print("SenseVoice CPU:", text)


if __name__ == "__main__":
    check(*sys.argv[1:])
