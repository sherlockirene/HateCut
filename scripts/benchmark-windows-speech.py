"""Measure a disposable project with the installed CLI. No transcript or paths in reports."""
from collections import Counter
import ctypes as c
import re
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


class Accounting(c.Structure):
    _fields_ = [(key, c.c_int64) for key in ("user", "kernel", "last_user", "last_kernel")] + [
        (key, c.c_uint32) for key in ("faults", "processes", "active", "terminated")]


class Limits(c.Structure):
    # JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64, including IO_COUNTERS.
    _fields_ = [("basic", c.c_uint64 * 8), ("io", c.c_uint64 * 6),
                ("process_limit", c.c_size_t), ("job_limit", c.c_size_t),
                ("process_peak", c.c_size_t), ("job_peak", c.c_size_t)]


class ProcessTree:
    """Attach this isolated runner before launching anything. Even short children count."""
    def __init__(self):
        assert c.sizeof(c.c_void_p) == 8 and c.sizeof(Limits) == 144
        api = c.WinDLL("kernel32", use_last_error=True)
        handle, ptr, word = c.c_void_p, c.c_void_p, c.c_uint32
        api.CreateJobObjectW.argtypes = [ptr, c.c_wchar_p]
        api.CreateJobObjectW.restype = handle
        api.AssignProcessToJobObject.argtypes = [handle, handle]
        api.QueryInformationJobObject.argtypes = [handle, word, ptr, word, ptr]
        api.CloseHandle.argtypes = [handle]
        self.api = api
        self.job = api.CreateJobObjectW(None, None)
        if not self.job or not api.AssignProcessToJobObject(self.job, handle(-1)):
            raise c.WinError(c.get_last_error())

    def query(self, kind, struct):
        data = struct()
        if not self.api.QueryInformationJobObject(self.job, kind, c.byref(data), c.sizeof(data), None):
            raise c.WinError(c.get_last_error())
        return data

    def snapshot(self):
        return self.query(1, Accounting)

    def finish(self, before):
        deadline = time.monotonic() + 5
        after = self.snapshot()
        while after.active > 1 and time.monotonic() < deadline:
            time.sleep(.05)
            after = self.snapshot()
        children = after.processes - before.processes - 1  # exclude the CLI itself
        cpu = after.user + after.kernel - before.user - before.kernel
        return dict(cpuMs=round(cpu / 10000, 1), childStarts=children,
                    remaining=after.active - 1, peakMiBToDate=round(self.query(9, Limits).job_peak / 2**20, 1))


def classify(row, stderr):
    media = Counter(re.findall(r"HC_MEDIA (ffprobe|ffmpeg|encode|decode|pcm_pipe|pcm_file)\b", stderr))
    loads = re.findall(r"HC_MODEL (align|transcribe|punctuate) ([124]) (\d+)", stderr)
    # Fixtures have one audio stream. Compare requested 48kHz output intervals,
    # excluding codec pre-roll and discarded input before sequential trims.
    end = requested = overlap = 0
    ranges = re.findall(r"HC_RANGE (\d+) (\d+)", stderr)
    for left, right in sorted((int(a), int(b)) for a, b in ranges):
        requested += right - left
        overlap += max(0, min(end, right) - left)
        end = max(end, right)
    row["pcmRequestedMs"] = round(requested / 48, 1)
    row["pcmOverlapMs"] = round(overlap / 48, 1)
    row["media"] = dict(media)
    row["modelLoads"] = dict(Counter(name for name, _, _ in loads))
    row["initMs"] = {name: int(ms) for name, _, ms in loads}
    row["threads"] = {name: int(count) for name, count, _ in loads}
    if "childStarts" in row:
        row["unclassified"] = row["childStarts"] - sum(media.values()) - len(loads)


def baseline(cli, recording, ffmpeg, folder, report, seconds, threads):
    audio = folder / "访谈 样本.wav"
    subprocess.run([ffmpeg, "-v", "error", "-stream_loop", "-1", "-i", recording, "-t", str(seconds), "-ac", "1",
                    "-ar", "16000", audio], check=True, timeout=60)
    command = [cli]
    tree = ProcessTree() if os.name == "nt" else None
    env = dict(os.environ, XDG_CONFIG_HOME=str(folder), HATECUT_BENCH_THREADS=str(threads))
    if tree:
        env.pop("PODCAST_SPEECH_CONFIG", None)
        env["PATH"] = str(Path(os.environ["SYSTEMROOT"]) / "System32")

    def run(phase, *args):
        before = tree.snapshot() if tree else None
        start = time.perf_counter()
        proc = subprocess.run(command + list(args), cwd=folder, env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, timeout=300)
        row = report[phase] = {"wallMs": round(1000 * (time.perf_counter() - start), 1)}
        if tree:
            row.update(tree.finish(before))
            assert row["remaining"] == 0 and row["childStarts"] >= 0, (phase, row)
        classify(row, proc.stderr.decode("utf-8", errors="replace"))
        reply = json.loads(proc.stdout)
        if proc.returncode or not reply["ok"]:
            raise RuntimeError((phase, proc.returncode, reply.get("error", {}).get("code")))
        return reply["result"]

    try:
        created = run("import", "project", "from-audio", "--input", audio, "--output", folder)
        assert created["state"] == "queued"
        command.extend(["--project", created["path"]])
        status = run("speech", "speech", "run")[0]
        assert not any(status[key] for key in ("failed", "running", "queued"))
        for stage in ("transcription", "alignment", "punctuation"):
            assert status[stage]["done"], stage
            report["speech"][stage] = status[stage]["done"]
        speech = report["speech"]
        speech["seconds"] = seconds
        speech["rtf"] = round(speech["wallMs"] / (seconds * 1000), 4)
        assert speech["modelLoads"] == dict(transcribe=1, align=1, punctuate=1), speech
        if threads:
            assert speech["threads"] == dict(transcribe=threads, align=threads, punctuate=1), speech
        if threads or seconds > 60:
            return
        run("reopen", "speech", "prepare")
        assert not report["reopen"]["modelLoads"]
        assert run("status", "speech", "status")[0] == status
        run("clear", "wave", "clear-cache")
        prepare = ("wave", "prepare", "--asset", "asset-1")
        cold = run("cold", *prepare)
        assert not cold["cacheHit"] and cold["sampleCount"] > 0
        for phase in ("warm1", "warm2", "warm3"):
            warm = run(phase, *prepare)
            assert warm["cacheHit"] and warm["sampleCount"] == cold["sampleCount"]
            if tree:
                assert report[phase]["childStarts"] == 0, (phase, report[phase])
        if tree:
            assert report["cold"]["childStarts"] > 0
    finally:
        if tree:
            tree.api.CloseHandle(tree.job)


def compare(output, seconds=60, threads=0):
    # A fresh interpreter owns each Job. Never nest successive measurements.
    subprocess.run([sys.executable, "-X", "utf8", __file__, *sys.argv[1:4],
                    output, str(seconds), str(threads)], check=True, timeout=420)
    return json.loads(output.read_text(encoding="utf-8"))


if __name__ == "__main__":
    metrics = {}
    try:
        with tempfile.TemporaryDirectory(prefix="HateCut 基线 ") as temp:
            folder = Path(temp)
            if len(sys.argv) == 7:
                baseline(*sys.argv[1:4], folder, metrics, int(sys.argv[5]), int(sys.argv[6]))
            else:
                output = folder / "trial.json"
                sample = {"childStarts": 3}
                classify(sample, "HC_MEDIA pcm_file\nHC_MODEL align 2 100\n"
                         "HC_RANGE 0 48000\nHC_RANGE 48000 96000\nHC_RANGE 24000 72000\n")
                assert sample["pcmOverlapMs"] == 1000 and sample["unclassified"] == 1
                metrics.update(compare(output))
                for threads in (1, 2, 4):
                    metrics[f"threads{threads}"] = compare(output, threads=threads)["speech"]
                metrics["long"] = compare(output, seconds=300)["speech"]
                assert metrics["long"]["transcription"] > metrics["speech"]["transcription"]
    finally:
        Path(sys.argv[4]).write_text(json.dumps(metrics, indent=2), encoding="utf-8")
        print("Speech baseline:", json.dumps(metrics), flush=True)
