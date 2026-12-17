"""Run the original strict A/B diagnostic on the public demo, not the signing gate."""

import argparse
from contextlib import contextmanager
from hashlib import file_digest
import json
from pathlib import Path
import platform
import selectors
import statistics
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic
import wave

from coreml_catalog import DEMO_SHA, identities

DEMO = Path(__file__).resolve().parents[2] / "src-tauri/resources/intro-demo/recording.flac"


@contextmanager
def worker(command, folder):
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, cwd=folder,
                          env={"HOME": str(folder), "PATH": "/usr/bin:/bin"}) as process:
        with selectors.DefaultSelector() as wait:
            wait.register(process.stdout, selectors.EVENT_READ)
            try:
                yield process, wait
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()


def talk(worker, request):
    process, wait = worker
    start = monotonic()
    process.stdin.write(json.dumps(request) + "\n")
    process.stdin.flush()
    if not wait.select(timeout=150):
        raise ValueError("recognition did not respond within 150 seconds")
    line = process.stdout.readline()
    if not line:
        raise ValueError("recognizer exited without a response")
    response = json.loads(line)
    if set(response) != {"items", "annotations"}:
        raise ValueError("invalid response or failed recognition")
    left, right = request["ownedStartMs"], request["ownedEndMs"]
    previous = left
    for item in response["items"]:
        if not previous <= item["startMs"] < item["endMs"] <= right or not item["text"]:
            raise ValueError("recognized content outside owned window")
        previous = item["endMs"]
    for item in response["annotations"]:
        if item["kind"] != "emotion" or item["startMs"] != left or item["endMs"] != right:
            raise ValueError("invalid annotation coverage")
    return response, monotonic() - start


def edits(x, y):
    row = list(range(len(y) + 1))
    for i, a in enumerate(x, 1):
        after = [i]
        for j, b in enumerate(y, 1):
            after.append(min(after[-1] + 1, row[j] + 1, row[j-1] + (a != b)))
        row = after
    return row[-1]


def verify(opts):
    if platform.machine() != "arm64":
        raise ValueError("the normal Core ML worker gate requires an Apple Silicon environment")
    with DEMO.open("rb") as f:
        if file_digest(f, "sha256").hexdigest() != DEMO_SHA:
            raise ValueError("only the reviewed public synthetic demo is accepted")
    proof = identities(opts.model)
    cases = ((7, 0, 7000), (12, 1500, 10500), (28, 1500, 26500))
    with TemporaryDirectory(prefix="hatecut-coreml-contract.") as scratch:
        folder = Path(scratch).resolve()
        requests = []
        for n, a, b in cases:
            samples = subprocess.check_output([opts.ffmpeg, "-nostdin", "-v", "error", "-ss",
                "4", "-t", str(n), "-i", DEMO, "-ac", "1", "-ar", "16000", "-c:a",
                "pcm_s16le", "-f", "s16le", "-"], timeout=30)
            if len(samples) != n * 32000:
                raise ValueError("fixture duration changed")
            target = folder / f"{n}s.wav"
            with wave.open(str(target), "wb") as f:
                f.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                f.writeframes(samples)
            requests.append(dict(op="transcribe", audio=str(target), ownedStartMs=a, ownedEndMs=b))
        evidence = []
        with worker([opts.cpu, "transcribe", opts.onnx], folder) as cpu, \
             worker([opts.coreml, "transcribe", opts.model], folder) as core:
            for request, (seconds, _, _) in zip(requests, cases, strict=True):
                expected, cpu_cold = talk(cpu, request)
                actual, core_cold = talk(core, request)
                text = lambda r: "".join(s["text"] for s in r["items"])
                baseline, found = text(expected), text(actual)
                error = edits(baseline, found) / max(1, len(baseline))
                if len(baseline) < 8 or error > 0.03 or expected["annotations"] != actual["annotations"]:
                    raise ValueError(f"Mandarin output differs on the {seconds}s public sample")
                med = {}
                for label, proc, original in (("cpu", cpu, expected), ("coreml", core, actual)):
                    trials = []
                    for _ in range(2):
                        again, elapsed = talk(proc, request)
                        if again != original:
                            raise ValueError(f"unstable {label} result")
                        trials.append(elapsed)
                    med[label] = round(statistics.median(trials), 4)
                evidence.append({"duration": seconds, "characters": len(baseline), "cer": error,
                                 "firstForWindowSeconds": {"cpu": cpu_cold, "coreml": core_cold}, "warm": med})
    winner = sum(case["warm"]["coreml"] for case in evidence)
    baseline = sum(case["warm"]["cpu"] for case in evidence)
    if proof != identities(opts.model):
        raise ValueError("model files changed during verification")
    report = {"schema": 1, "architecture": "arm64", "modelFiles": proof,
              "fixtureSha256": DEMO_SHA, "cases": evidence,
              "computePolicy": "CPU and Neural Engine requested; measured at worker reply",
              "coremlToCpuWarmRatio": round(winner / baseline, 4)}
    print(json.dumps(report, sort_keys=True))
    if winner > 0.9 * baseline:
        raise ValueError("candidate is not at least 10% faster on this machine")


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    for name in ("ffmpeg", "cpu", "onnx", "coreml", "model"):
        cli.add_argument(f"--{name}", type=lambda p: Path(p).resolve(strict=True), required=True)
    verify(cli.parse_args())
