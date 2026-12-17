"""Deterministic 16 kHz SenseVoice fbank, LFR and CMVN for a CPU MLProgram."""

import math
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F


def cmvn(path: Path):
    text = path.read_text()
    vectors = []
    for name in ("AddShift", "Rescale"):
        contents = text.split(f"<{name}>", 1)[1].split("[", 1)[1].split("]", 1)[0]
        values = torch.tensor([float(s) for s in contents.split()], dtype=torch.float32)
        if values.shape != (560,) or not values.isfinite().all():
            raise ValueError("unexpected publisher normalization shape")
        vectors.append(values)
    return vectors


class Frontend(nn.Module):
    def __init__(self, source: Path):
        super().__init__()
        # Kaldi, snip_edges=True, Hamming, 25 ms / 10 ms, dither=0.
        idx = torch.arange(400, dtype=torch.float32)
        bins = torch.arange(257, dtype=torch.float32)
        angle = (math.tau / 512) * idx[:, None] * bins[None, :]
        self.register_buffer("frames", torch.eye(400).unsqueeze(1))
        self.register_buffer("window", 0.54 - 0.46 * torch.cos(math.tau * idx / 399))
        self.register_buffer("real", angle.cos())
        self.register_buffer("imag", angle.sin())
        hz = bins * (16000 / 512)
        mels = 1127.0 * (1 + hz / 700.0).log()
        left = 1127.0 * math.log1p(20 / 700.0)
        right = 1127.0 * math.log1p(8000 / 700.0)
        center = torch.linspace(left, right, 82)
        l = (mels[:, None] - center[:-2]) / (center[1:-1] - center[:-2])
        r = (center[2:] - mels[:, None]) / (center[2:] - center[1:-1])
        mel_weights = torch.minimum(l, r).clamp(min=0.0)
        mel_weights[-1].zero_()
        self.register_buffer("mel", mel_weights)
        # Seven consecutive 80-d frames, stride 6; reflect neither edge.
        # The official WavFrontend repeats the first and last frames.
        lfr = torch.eye(560).reshape(560, 7, 80).transpose(1, 2)
        self.register_buffer("lfr", lfr)
        shift, scale = cmvn(source)
        self.register_buffer("shift", shift)
        self.register_buffer("scale", scale)

    def forward(self, waveform):
        frame = F.conv1d(waveform.unsqueeze(1), self.frames, stride=160).transpose(1, 2)
        frame = frame - frame.mean(dim=-1, keepdim=True)
        first = frame[:, :, :1] * 0.03
        frame = torch.cat((first, frame[:, :, 1:] - 0.97 * frame[:, :, :-1]), dim=-1) * self.window
        power = (frame @ self.real).square() + (frame @ self.imag).square()
        mel = (power @ self.mel).clamp_min(1.1920928955078125e-7).log()
        padded = F.pad(mel.transpose(1, 2), (3, 3), mode="replicate")
        features = F.conv1d(padded, self.lfr, stride=6).transpose(1, 2)
        return (features + self.shift) * self.scale
