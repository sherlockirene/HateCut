#pragma once
#include "c-api.h"
#include <algorithm>
#include <cmath>
#include <memory>

namespace sensevoice {
inline SherpaOnnxOfflineRecognizerConfig config() {
  SherpaOnnxOfflineRecognizerConfig c{};
  c.feat_config.sample_rate = 16000;
  c.feat_config.feature_dim = 80;
  c.model_config.sense_voice.model = "model.int8.onnx";
  c.model_config.sense_voice.language = "zh";
  c.model_config.tokens = "tokens.txt";
  c.model_config.num_threads = 4;
  c.model_config.provider = "cpu";
  c.decoding_method = "greedy_search";
  return c;
}

using Result = std::unique_ptr<const char, decltype(&SherpaOnnxDestroyOfflineStreamResultJson)>;
template<class Accepted, class Decoded>
Result decode(const SherpaOnnxOfflineRecognizer *r, const SherpaOnnxWave *w,
              Accepted accepted, Decoded decoded) {
  auto stream = SherpaOnnxCreateOfflineStream(r);
  if (!stream) return Result(nullptr, SherpaOnnxDestroyOfflineStreamResultJson);
  SherpaOnnxAcceptWaveformOffline(stream, 16000, w->samples, w->num_samples);
  accepted();
  SherpaOnnxDecodeOfflineStream(r, stream);
  decoded();
  Result raw(SherpaOnnxGetOfflineStreamResultAsJson(stream),
             SherpaOnnxDestroyOfflineStreamResultJson);
  SherpaOnnxDestroyOfflineStream(stream);
  return raw;
}

// Windows and Foundation keep their own UTF-8/Unicode string handling.
class Groups {
  int left, right, first = 0, last = 0;
  bool active = false;
public:
  Groups(int begin, int end) : left(begin), right(end) {}
  template<class Emit>
  void finish(Emit emit) {
    if (active) emit(first, std::min(right, last + 120));
    active = false;
  }
  template<class Emit>
  bool accept(double seconds, bool blank, Emit emit) {
    int t = static_cast<int>(std::lround(seconds * 1000));
    if (t < left || t >= right || (blank && !active)) return false;
    if (!blank && active && t - last >= 400) finish(emit);
    if (!active) first = t;
    active = true;
    last = t;
    return true;
  }
};
}
