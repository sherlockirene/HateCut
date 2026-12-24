#pragma once
#include "c-api.h"
#include <memory>

namespace speech_punctuation {
inline auto config() {
  SherpaOnnxOfflinePunctuationConfig c{};
  c.model.ct_transformer = "punc.onnx";
  c.model.num_threads = 1;
  c.model.provider = "cpu";
  return c;
}

inline auto predict(const SherpaOnnxOfflinePunctuation *model, const char *text) {
  return std::unique_ptr<const char, decltype(&SherpaOfflinePunctuationFreeText)>(
      SherpaOfflinePunctuationAddPunct(model, text), SherpaOfflinePunctuationFreeText);
}
}
