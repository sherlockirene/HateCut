#include "../vad.h"
#include <cassert>

int main() {
  float samples[513] = {1};
  samples[512] = 2;
  auto x = speech_onnx::vad_input(samples, 513);
  assert(x.size() == 1152 && x[64] == 1 && x[576 + 64] == 2 && x.back() == 0);

  float y[8] = {};
  assert(speech_onnx::vad_spans(y, 8, 4096).empty());
  y[0] = y[7] = 1;
  auto spans = speech_onnx::vad_spans(y, 8, 4096);
  assert(spans.size() == 2 && spans.front().first == 0 && spans.front().second == 32);
  assert(spans.back().first == 224 && spans.back().second == 256);

  for (auto &v : y) v = 1;
  auto one = speech_onnx::vad_spans(y, 8, 4000);
  assert(one.size() == 1 && one[0].first == 0 && one[0].second == 250);
}
