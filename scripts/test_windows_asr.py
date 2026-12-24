"""Check the installed CLI's normal speech queue against the Mandarin demo."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import wave


def check_detector(run, native, audio, folder, env):
    inventory = run("storage", "inspect")
    root = next(Path(item["paths"][0]) for item in inventory["items"]
                if Path(item["paths"][0]).name == "components") / "windows-speech"
    active = (root / "win-speech.active").read_text(encoding="utf-8")
    assert active.startswith("win-speech-") and Path(active).name == active
    silent = folder / "静音.wav"
    with wave.open(str(silent), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        out.writeframes(bytes(32000))
    requests = "".join(json.dumps({"op": "vad", "audio": str(p)}) + "\n"
                       for p in (audio, silent, audio))
    probe = subprocess.run([native, "vad", root / active], input=requests.encode(),
                           env=env, stdout=subprocess.PIPE, timeout=30, check=True)
    first, empty, repeat = [json.loads(line)["spans"] for line in probe.stdout.splitlines()]
    assert first and first == repeat and empty == [], (first, empty, repeat)
    end = 0
    for span in first:
        assert end <= span["startMs"] < span["endMs"] <= 9000, span
        end = span["endMs"]
    print("Silero VAD speech / silence / repeat:", len(first), len(empty), len(repeat))


def check(cli, source, config, ffmpeg, agent=None):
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
        managed = config == "--managed"
        if not managed:
            default.write_bytes(Path(config).read_bytes())

        profiles = {} if managed else json.loads(default.read_bytes())
        if os.name == "nt":
            native = Path(cli).parent / "PodcastSpeech" / "podcast-speech.exe"
            for mode in (() if managed else ("transcribe", "align")):
                assert Path(profiles[mode]["program"]).samefile(native)
                assert profiles[mode]["args"][0] == mode
            env["PATH"] = str(Path(os.environ["SYSTEMROOT"]) / "System32")
            for key in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV"):
                env.pop(key, None)

        if os.name == "nt" and not managed:
            model = profiles["transcribe"]["args"][1]
            probe = subprocess.run([native, "transcribe", model], input=b'bad-json\n{"op":"align"}\n',
                                   env=env, stdout=subprocess.PIPE, timeout=60, check=True)
            replies = [json.loads(line) for line in probe.stdout.splitlines()]
            assert len(replies) == 2 and all("error" in row for row in replies), replies

        def run(*args):
            # Keep project intake headless. Exercise the connected CLI for all
            # other commands, including model discovery, transcription and edits.
            binary = cli if args[:2] == ("project", "from-audio") else agent or cli
            proc = subprocess.run([binary, *command[1:], *args], env=env, stdout=subprocess.PIPE,
                                  timeout=120, cwd=folder)
            result = json.loads(proc.stdout)
            assert proc.returncode == 0 and result["ok"], result
            return result["result"]

        if managed:
            catalog = run("components", "list")
            assert catalog["windowsSpeech"]["installed"] and not catalog["override"], catalog
            ready = run("components", "profiles")
            assert ready["nativeReady"] and ready["vadReady"], ready
            rows = {item["id"]: item for item in catalog["models"]}
            for name in ("vad", "punctuate"):
                assert rows[name]["actions"] == ["repair", "remove"], rows[name]
                assert rows[name]["dependencies"] == ["speech"]
            check_detector(run, native, audio, folder, env)
        created = run("project", "from-audio", "--input", audio, "--output", folder)
        assert created["state"] == "queued", created
        command.extend(["--project", created["path"]])
        invalid = folder / "incomplete.json"
        invalid.write_text(json.dumps({"transcribe": profiles.get("transcribe", {"program": cli, "model": "incomplete"})}),
                           encoding="utf-8")
        failed = subprocess.run([agent or cli, *command[1:], "speech", "run"], cwd=folder, stdout=subprocess.PIPE,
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
        if managed or "punctuate" in profiles:
            assert status["punctuation"]["done"] and not status["punctuation"]["failed"], status
            assert any(mark in text for mark in "，。？！"), text
            print("CT-Transformer:", text)
        full = managed or "align" in profiles
        if full:
            assert status["alignment"]["done"] and not status["alignment"]["review"], status
            assert all(w.get("characterTimed") for w in words[:6])
        else:
            assert not any(w.get("characterTimed") for w in words)
        run("speech", "prepare")
        assert run("speech", "status")[0] == status
        assert run("timeline", "document")["words"] == words
        print("SenseVoice CPU:", text)
        if not full:
            return

        def edit(operation):
            revision = str(run("timeline", "document")["revision"])
            path = folder / "剪辑.json"
            path.write_text(json.dumps(operation), encoding="utf-8")
            run("timeline", "edit", "--base-revision", revision, "--input", path)

        original = run("timeline", "read")["sampleCount"]
        quote = "".join(w["text"] for w in words[2:6])
        selection = folder / "选字.json"
        selection.write_text(json.dumps({"quote": quote}), encoding="utf-8")
        run("document", "delete-text", "--input", selection, "--apply")
        doc = run("timeline", "document")
        cut, = [t for t in doc["editTraces"] if t["kind"] == "delete"]
        assert cut["text"] == quote and cut["canRestore"]
        removed = run("timeline", "read")["sampleCount"]
        assert original - removed == cut["audioFrames"] > 0
        edit({"op": "restore_delete", "deleteId": cut["deleteId"], "selection": {"start": 1, "end": 3}})
        partial = run("timeline", "document")
        restored = run("timeline", "read")["sampleCount"]
        assert removed < restored < original
        assert "".join(w["text"] for w in partial["words"]) == text[:2] + text[3:5] + text[6:]
        for actual, expected in zip(partial["words"][2:4], words[3:5]):
            for field in ("sourceStartFrame", "sourceEndFrame"):
                assert actual[field] == expected[field], (actual, expected)
        rest = [t for t in partial["editTraces"] if t["kind"] == "delete"]
        assert sorted(t["text"] for t in rest) == sorted([quote[0], quote[-1]])
        for row in rest:
            edit({"op": "restore_delete", "deleteId": row["deleteId"]})
        assert run("timeline", "read")["sampleCount"] == original
        assert "".join(w["text"] for w in run("timeline", "document")["words"]) == text
        print("Aligned edit frames:", original, removed, restored, original)

        # The shipped demo starts with sentence-level captions, not ASR words.
        del command[1:]
        other = run("project", "from-audio", "--input", audio, "--output", folder,
                    "--name", "整句字幕", "--no-speech")
        command.extend(["--project", other["path"]])
        srt = folder / "整句.srt"
        srt.write_text("1\n00:00:00,000 --> 00:00:09,000\n" + text + "\n", encoding="utf-8")
        run("track", "import-srt", "--asset", "asset-1", "--stream", "0", "--input", srt)
        assert not run("timeline", "document")["words"][0].get("characterTimed")
        edit({"op": "delete_ranges", "ranges": [{"start": 0, "end": original}]})
        trace, = [t for t in run("timeline", "document")["editTraces"] if t["kind"] == "delete"]
        edit({"op": "restore_delete", "deleteId": trace["deleteId"], "selection": {"start": 2, "end": 6}})
        part = run("timeline", "document")["words"]
        assert "".join(w["text"] for w in part) == text[2:6], part
        assert all(w.get("characterTimed") for w in part), part
        print("On-demand alignment:", text[2:6])


if __name__ == "__main__":
    check(*sys.argv[1:])
