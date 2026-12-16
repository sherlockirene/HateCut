"""Validate a generated fa-zh ONNX graph against fictional Mandarin utterances."""
from hashlib import file_digest
import json
from pathlib import Path
import sys
import numpy as np
import onnx
import onnxruntime as ort
from scipy.signal import resample_poly
import soundfile as sf

def digest(path):
    with path.open("rb") as f:
        return file_digest(f, "sha256").hexdigest()

def verify(model, fixture):
    checksum = digest(model)
    graph = onnx.load(model, load_external_data=False)
    assert all(t.data_location != onnx.TensorProto.EXTERNAL for t in graph.graph.initializer)
    onnx.checker.check_model(graph)
    print(f"align.onnx {model.stat().st_size} bytes SHA256={checksum}; historical digest match={checksum == '33c708d520233bb1eae13e4e2cc2f51857642180c0b2fd56d7774f093a80e644'}", flush=True)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
    assert [x.name for x in session.get_inputs()] == ["audio"]
    assert [x.name for x in session.get_outputs()] == ["alpha"]

    audio = fixture / "recording.flac"
    assert digest(audio) == "559f34d40b5fb3e4aa1144a6ed1ec8a6b704e171ea4b0614ec08e8f68793d432"
    timings = json.loads((fixture / "timing.json").read_text())["lines"]
    texts = {x["id"]: x["text"] for x in json.loads((fixture / "script.json").read_text())["lines"]}
    start = 0
    checked = 0
    lengths = set()
    for line in timings[:3]:
        end = line["endFrame"]
        if line["id"] in ("opening", "first-fumble"):
            x, rate = sf.read(audio, start=start, frames=end-start, dtype="float32")
            assert rate == 48000 and x.ndim == 1
            mono = resample_poly(x, 1, 3).astype(np.float32)
            units = sum("\u3400" <= c <= "\u9fff" for c in texts[line["id"]])
            alpha = session.run(["alpha"], {"audio": mono})[0]
            assert units > 10 and alpha.ndim == 1 and np.isfinite(alpha).all() and (alpha >= 0).all()
            assert alpha.sum() > 0
            # Same CIF threshold, -30ms frame offset and span clipping as worker.mm.
            scale = np.float32(units+1) / np.sum(alpha, dtype=np.float32)
            acc = np.float32(0)
            hits = []
            for i, strength in enumerate(alpha):
                acc += strength * scale
                if acc >= np.float32(.9999):
                    hits.append(i*20-30)
                    acc -= np.float32(.9999)
            assert len(hits) == units+1, (line["id"], len(hits), units)
            for i in range(1,len(hits)):
                b = hits[i-1]
                e = min(b+240, hits[i])
                if i+1 == len(hits) and e == hits[i]:
                    tail = len(alpha)*20
                    e = (tail+hits[i])//2 if tail-hits[i] > 100 else tail
                assert 0 <= max(0,b) < e <= len(mono)//16+120
            print(f"Fictional Mandarin alignment PASS ({line['id']}): {units} spans, {len(mono)//16} ms input, {len(alpha)} alpha frames", flush=True)
            lengths.add(len(alpha))
            checked += 1
        start = end
    assert checked == 2 and len(lengths) == 2


if __name__ == "__main__":
    verify(Path(sys.argv[1]), Path(sys.argv[2]))
