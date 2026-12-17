"""Build the optional production catalog; the existing component signer signs the JSON."""

from gzip import GzipFile
from hashlib import file_digest
import json
from math import isfinite
from pathlib import Path
import shutil
import sys

DEMO_SHA = "559f34d40b5fb3e4aa1144a6ed1ec8a6b704e171ea4b0614ec08e8f68793d432"

PREFIX = "speech-production-0.1.1-arm64-sensevoice-coreml"
VERSION = "0.1.0"
FILES = tuple(
    (f"{stage}-{label}", f"{folder}.mlmodelc/{relative}")
    for stage, folder in (("frontend", "SenseVoicePreprocessor"), ("encoder", "SenseVoiceSmall_int8"))
    for label, relative in (
        ("analytics.bin", "analytics/coremldata.bin"),
        ("metadata.bin", "coremldata.bin"),
        ("metadata.json", "metadata.json"),
        ("model.mil", "model.mil"),
        ("weight.bin", "weights/weight.bin"),
    )
) + (("vocab.json", "vocab.json"),)
PINS = Path(__file__).resolve().parent / "coreml"


def digest(path):
    with path.open("rb") as f:
        return file_digest(f, "sha256").hexdigest()


def identities(source):
    names = {"SenseVoicePreprocessor.mlmodelc", "SenseVoiceSmall_int8.mlmodelc"}
    actual = {
        str(p.relative_to(source)) for n in names for p in (source / n).rglob("*")
        if p.is_symlink() or not p.is_dir()
    } | {"vocab.json"}
    if actual != {name for _, name in FILES}:
        raise ValueError("unexpected Core ML model files")
    result = {}
    for name, rel in FILES:
        file = source / rel
        if file.resolve(strict=True) != file or not file.is_file() or not file.stat().st_size:
            raise ValueError("only non-empty regular model files are allowed")
        result[name] = digest(file)
    return result


def validate_receipt(verified, actual):
    # The original 3%-per-window report remains recorded exactly. The
    # maintainer approved one edit at short-window count granularity, with
    # the 3% cap retained for whole sessions and for longer windows.
    cases = verified["cases"]
    if (verified["schema"] != 1 or verified["architecture"] != "arm64"
            or verified["fixtureSha256"] != DEMO_SHA or verified["modelFiles"] != actual
            or [x["duration"] for x in cases] != [7, 12, 28]
            or verified["backendFallbacks"] != 0
            or verified["finiteOutput"] is not True
            or verified["repeatStable"] is not True):
        raise ValueError("native worker acceptance is missing or does not match candidate")
    for row in cases:
        count, edits = row["characters"], row["edits"]
        if (type(count) is not int or count < 8 or type(edits) is not int
                or not 0 <= edits <= max(1 if count < 34 else 0, count * 3 // 100)
                or row["sameEmotions"] is not True
                or type(row["maxMatchingBoundaryDiffMs"]) is not int
                or not 0 <= row["maxMatchingBoundaryDiffMs"] <= 60):
            raise ValueError("native worker per-window acceptance failed")
        for duration in ("cpuWarmSeconds", "coremlWarmSeconds", "coremlFirstSeconds"):
            if not isfinite(row[duration]) or row[duration] <= 0:
                raise ValueError("native worker timing evidence is missing")
    if sum(x["edits"] for x in cases) * 100 > sum(x["characters"] for x in cases) * 3:
        raise ValueError("native worker pooled text acceptance failed")
    measured = sum(x["coremlWarmSeconds"] for x in cases) / sum(x["cpuWarmSeconds"] for x in cases)
    if not 0 < measured <= 0.9 or abs(measured - verified["coremlToCpuWarmRatio"]) > 0.0001:
        raise ValueError("native worker timing acceptance failed")


def prepare(source, proof, output):
    # A receipt must come from verification on exactly these files, not a
    # different batch built from the same checkpoint or an Intel CPU test.
    verified = json.loads(proof.read_text())
    actual = identities(source)
    validate_receipt(verified, actual)
    expected = json.loads((PINS.parent / "production-models.lock.json").read_text())["sensevoice"]
    layout = json.loads((PINS / "provenance.json").read_text())
    lineage = json.loads((source / "provenance.json").read_text())
    if lineage.get("source") != expected or lineage.get("layout") != layout:
        raise ValueError("unexpected model lineage")
    output.mkdir(mode=0o700)
    entries = []
    for name, rel in FILES:
        file = source / rel
        dest = output / f"{PREFIX}-{name}.gz"
        with file.open("rb") as contents, dest.open("xb") as written, \
             GzipFile(filename="", fileobj=written, mode="wb", compresslevel=1, mtime=0) as archive:
            shutil.copyfileobj(contents, archive)
        entries.append(dict(name=name, size=file.stat().st_size, packed=dest.stat().st_size,
                            sha256=actual[name], packedSha256=digest(dest)))
    if actual != identities(source):
        raise ValueError("model files changed while packaging")
    manifest = {"schema": 1, "id": "sensevoice-coreml", "version": VERSION, "arch": "aarch64",
                "purpose": "production", "license": "Apache-2.0", "provider": "apple-coreml",
                "sourceRevision": expected["revision"], "contract": 1, "files": entries}
    (output / f"{PREFIX}.json").write_text(json.dumps(manifest, indent=2) + "\n")
    (output / f"{PREFIX}-provenance.json").write_text(json.dumps(lineage, indent=2) + "\n")
    (output / f"{PREFIX}-acceptance.json").write_text(json.dumps(verified, indent=2) + "\n")
    vendor_license = source / "ane_layout/LICENSE"
    if digest(vendor_license) != layout["layoutCode"]["files"]["LICENSE"]:
        raise ValueError("missing Apache upstream license notice")
    shutil.copyfile(vendor_license, output / f"{PREFIX}-Apache-2.0.txt")


if __name__ == "__main__":
    model, receipt, stage = map(Path, sys.argv[1:])
    prepare(model.resolve(strict=True), receipt.resolve(strict=True), stage)
