#pragma once
#include <algorithm>
#include <cstddef>
#include <utility>
#include <vector>

namespace speech_onnx {
// Silero v6 takes 512 samples with 64 samples of left context at 16 kHz.
inline std::vector<float> vad_input(const float *samples, int n) {
  int frames = n / 512 + 1;
  std::vector<float> x(frames * 576, 0);
  for (int i = 0; i < frames; i++)
    for (int j = 0; j < 576; j++) {
      int k = i * 512 + j - 64;
      if (k >= 0 && k < n)
        x[i * 576 + j] = samples[k];
    }
  std::fill(x.begin() + (frames - 1) * 576 + 512, x.end(), 0.0f);
  return x;
}

inline std::vector<std::pair<int, int>> vad_spans(const float *y, std::size_t len, int n) {
  std::vector<std::pair<int, int>> spans;
  int begin = -1, end = -1;
  for (int i = 0; i < static_cast<int>(len); i++) {
    if (y[i] >= .5) {
      end = -1;
      if (begin < 0) begin = i;
    }
    if (y[i] < .35 && begin >= 0) {
      if (end < 0) end = i;
      if (i - end >= 5) {
        spans.emplace_back(begin * 32, end * 32);
        begin = end = -1;
      }
    }
  }
  if (begin >= 0 && begin * 32 < n / 16)
    spans.emplace_back(begin * 32, n / 16);
  return spans;
}
}
