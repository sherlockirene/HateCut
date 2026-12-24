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
import threading
from statistics import median


if sys.platform == "darwin":
    import resource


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

        # Job notifications cover console hosts too. Keep aggregate accounting
        # authoritative if an image disappears before we can query its name.
        api.CreateIoCompletionPort.argtypes = [handle, handle, c.c_size_t, word]
        api.CreateIoCompletionPort.restype = handle
        api.SetInformationJobObject.argtypes = [handle, word, ptr, word]
        api.GetQueuedCompletionStatus.argtypes = [handle, ptr, ptr, ptr, word]
        api.OpenProcess.argtypes = [word, word, word]
        api.OpenProcess.restype = handle
        api.QueryFullProcessImageNameW.argtypes = [handle, word, c.c_wchar_p, ptr]
        self.port = api.CreateIoCompletionPort(handle(-1), None, 0, 1)
        association = (handle * 2)(1, self.port)
        if not self.port or not api.SetInformationJobObject(self.job, 7, association, c.sizeof(association)):
            raise c.WinError(c.get_last_error())
        self.images = Counter()
        self.peaks = []
        self.started = time.monotonic()
        self.stop = threading.Event()
        self.listener = threading.Thread(target=self.observe, daemon=True)
        self.listener.start()

    def observe(self):
        code, key, pid = c.c_uint32(), c.c_size_t(), c.c_void_p()
        while not self.stop.is_set():
            elapsed = time.monotonic() - self.started
            if elapsed >= 10 * (len(self.peaks) + 1):
                self.peaks.append(round(self.query(9, Limits).job_peak / 2**20, 1))
            if not self.api.GetQueuedCompletionStatus(self.port, c.byref(code), c.byref(key),
                                                      c.byref(pid), 100):
                continue
            if code.value != 6 or pid.value == os.getpid():  # JOB_OBJECT_MSG_NEW_PROCESS
                continue
            name = "unreadable"
            process = self.api.OpenProcess(0x1000, 0, pid.value)
            if process:
                try:
                    buf, size = c.create_unicode_buffer(32768), c.c_uint32(32768)
                    if self.api.QueryFullProcessImageNameW(process, 0, buf, c.byref(size)):
                        image = Path(buf.value).stem.lower()
                        name = image if image in ("ffmpeg", "ffprobe", "podcast-speech",
                                                  "podcastctl", "conhost", "openconsole") else "other"
                finally:
                    self.api.CloseHandle(process)
            self.images[name] += 1

    def close(self):
        self.stop.set()
        self.listener.join()
        self.api.CloseHandle(self.port)
        self.api.CloseHandle(self.job)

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
    prefixes = re.findall(r"HC_RANGE \d+ \d+ (\d+)", stderr)
    row["pcmPrefixMs"] = round(sum(map(int, prefixes)) / 48, 1)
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
        initial_images = tree.images.copy() if tree else None
        before = tree.snapshot() if tree else None
        if sys.platform == "darwin":
            usage = resource.getrusage(resource.RUSAGE_CHILDREN)
        start = time.perf_counter()
        proc = subprocess.run(command + list(args), cwd=folder, env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, timeout=900 if seconds >= 1800 else 300)
        row = report[phase] = {"wallMs": round(1000 * (time.perf_counter() - start), 1)}
        if sys.platform == "darwin":
            after = resource.getrusage(resource.RUSAGE_CHILDREN)
            row["cpuMs"] = round(1000 * (after.ru_utime + after.ru_stime - usage.ru_utime - usage.ru_stime), 1)
            row["childMaxRssMiBToDate"] = round(after.ru_maxrss / 2**20, 1)
        if tree:
            row.update(tree.finish(before))
            # Keep CLI launches separate from Job childStarts.
            images = tree.images.copy() - initial_images
            if phase == "speech":
                row["jobPeakMiBEvery10s"] = tree.peaks.copy()
            row["imagesIncludingCli"] = dict(images)
            row["missingEvents"] = max(0, row["childStarts"] + 1 - sum(images.values()))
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
        if tree or sys.platform == "darwin":
            assert speech["pcmRequestedMs"] > 0
            assert speech["pcmPrefixMs"] <= 2000 * speech["media"].get("pcm_pipe", 0), speech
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
            tree.close()


def compare(output, seconds=60, threads=0):
    # A fresh interpreter owns each Job. Never nest successive measurements.
    subprocess.run([sys.executable, "-X", "utf8", __file__, *sys.argv[1:4],
                    output, str(seconds), str(threads)], check=True, timeout=1020 if seconds >= 1800 else 420)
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
                         "HC_RANGE 0 48000 0\nHC_RANGE 48000 96000 48000\nHC_RANGE 24000 72000 24000\n")
                assert sample["pcmPrefixMs"] == 1500
                assert sample["pcmOverlapMs"] == 1000 and sample["unclassified"] == 1
                metrics.update(compare(output))
                trials = {threads: [] for threads in (1, 2, 4)}
                for order in ((1, 2, 4), (2, 4, 1), (4, 1, 2)):
                    for threads in order:
                        trials[threads].append(compare(output, threads=threads)["speech"])
                for threads, rows in trials.items():
                    middle = median(r["wallMs"] for r in rows)
                    metrics[f"threads{threads}"] = dict(next(r for r in rows if r["wallMs"] == middle),
                                                        trials=rows)
                metrics["long"] = compare(output, seconds=300)["speech"]
                metrics["stress"] = compare(output, seconds=1800)["speech"]
                assert metrics["stress"]["transcription"] > metrics["long"]["transcription"]
                assert metrics["long"]["transcription"] > metrics["speech"]["transcription"]
    finally:
        Path(sys.argv[4]).write_text(json.dumps(metrics, indent=2), encoding="utf-8")
        print("Speech baseline:", json.dumps(metrics), flush=True)
