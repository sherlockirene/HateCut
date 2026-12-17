"""Reproduce or re-pack only the exact reviewed public Core ML release weight."""

import argparse
import gzip
import importlib.util
import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory

from coreml_export_model import HERE, MODEL_INPUT, build, sha, verify_source

ASSET = "speech-production-0.1.1-arm64-sensevoice-coreml-encoder-weight.bin.gz"
MANIFEST = HERE / "coreml/production-manifest.json"
EXPECTED_RAW = (235667520, "32968b02a3712b500f1f9837cb893fc1604d396a4bdb04d6b52f744b38647457")
EXPECTED_PACKED = (209413526, "199c2195890b0ace34f3cfcfef29dd5eee7f9f54eb8abed2b7464325084c5bda")


def require_fingerprint(path, expected):
    if path.is_symlink() or not path.is_file():
        raise ValueError("payload must be a regular file")
    actual = (path.stat().st_size, sha(path))
    if actual != expected:
        # No different payload is uploaded even when generated from the same source.
        raise ValueError(f"exact published lock mismatch: {path.name}, {actual[0]} bytes, sha256:{actual[1]}")


def pack(raw, dest):
    manifest = json.loads(MANIFEST.read_text())
    weight = next(entry for entry in manifest["files"] if entry["name"] == "encoder-weight.bin")
    if ((weight["size"], weight["sha256"]) != EXPECTED_RAW
            or (weight["packed"], weight["packedSha256"]) != EXPECTED_PACKED):
        raise ValueError("the approved manifest is not the reviewed one")
    require_fingerprint(raw, EXPECTED_RAW)
    out = dest / ASSET
    with TemporaryDirectory(dir=dest, prefix=".verified-weight.") as scratch:
        part = Path(scratch) / ASSET
        with raw.open("rb") as payload, part.open("xb") as file,                 gzip.GzipFile(filename="", mode="wb", fileobj=file, compresslevel=1, mtime=0) as gz:
            # Preserve identical output to the original production staging.
            shutil.copyfileobj(payload, gz)
        require_fingerprint(part, EXPECTED_PACKED)
        out.hardlink_to(part)
    print(f"{out.name}: {EXPECTED_PACKED[0]} bytes sha256:{EXPECTED_PACKED[1]}", flush=True)


def recreate(dest, source=None):
    config = json.loads(MODEL_INPUT.read_text())["sensevoice"]
    config["files"] = {name: config["files"][name] for name in ("README.md", "model.pt")}
    with TemporaryDirectory(dir=os.environ.get("RUNNER_TEMP"), prefix="coreml-encoder.") as work:
        scratch = Path(work).resolve()
        if source is None:
            # Reuse the existing anonymous publisher transport: bounded HTTP
            # ranges, checked lengths/revision/SHA, no executing upstream code.
            spec = importlib.util.spec_from_file_location("production_source",
                                                        HERE / "production-model-check.py")
            transport = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(transport)
            source = scratch / "publisher"
            transport.acquire(config, source)
        verify_source(source, config)
        model = scratch / "output"
        model.mkdir()
        raw = build(source, model, json.loads((HERE / "coreml/provenance.json").read_text()),
                    encoder_weight_only=True)
        pack(raw, dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dest", type=Path)
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument("--local-source", type=Path, help="existing publisher inputs; no checkpoint download")
    inputs.add_argument("--raw-weight", type=Path, help="re-pack an existing exact compiled weight only")
    parser.add_argument("--verify-only", action="store_true", help="verify the exact existing compressed file")
    args = parser.parse_args()
    if args.verify_only:
        require_fingerprint(args.dest / ASSET, EXPECTED_PACKED)
    elif args.raw_weight is not None:
        pack(args.raw_weight, args.dest)
    else:
        recreate(args.dest, args.local_source)
