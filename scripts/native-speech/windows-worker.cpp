// JSON Lines adapter for the same local SenseVoice model as worker.mm.
#include "sensevoice.h"
#include "punctuation.h"
#include "alignment.h"
#include "vad.h"
#include "json.hpp"
#include <algorithm>
#include "benchmark.h"
#include <thread>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <set>
#include <cctype>

namespace fs = std::filesystem;
using json = nlohmann::json;

static json infer(const SherpaOnnxOfflineRecognizer *r, speech_onnx::Session *align, bool vad, const json &q) {
  if (q.at("op") != (vad ? "vad" : align ? "align" : "transcribe")) throw std::runtime_error("unsupported operation");
  // Read via a wide path even when the current Windows code page is not UTF-8.
  auto path = fs::u8path(q.at("audio").get<std::string>());
  std::ifstream file(path, std::ios::binary | std::ios::ate);
  std::streamoff size = file.tellg();
  if (size < 44 || size > 16 * 1024 * 1024) throw std::runtime_error("invalid audio window");
  std::string bytes(static_cast<size_t>(size), '\0');
  if (!file.seekg(0).read(bytes.data(), size)) throw std::runtime_error("audio read failed");
  std::unique_ptr<const SherpaOnnxWave, decltype(&SherpaOnnxFreeWave)> w(
      SherpaOnnxReadWaveFromBinaryData(bytes.data(), static_cast<int32_t>(size)), SherpaOnnxFreeWave);
  if (!w || w->sample_rate != 16000) throw std::runtime_error("expected 16 kHz PCM");
  if (vad) {
    auto x = speech_onnx::vad_input(w->samples, w->num_samples);
    auto y = align->run(x, true);
    json spans = json::array();
    for (auto [begin, end] : speech_onnx::vad_spans(y.data(), y.size(), w->num_samples))
      spans.push_back({{"startMs", begin}, {"endMs", end}});
    return {{"spans", spans}};
  }
  if (align) {
    const auto &units = q.at("units");
    if (!units.is_array()) throw std::runtime_error("expected units");
    json items = json::array();
    if (w->num_samples >= 400 && !units.empty()) {
      std::vector<float> audio(w->samples, w->samples + w->num_samples);
      auto y = align->run(audio);
      size_t i = 0;
      for (auto [start, end] : speech_onnx::boundaries(y.data(), y.size(), static_cast<int>(units.size())))
        items.push_back({{"text", units.at(i++)}, {"startMs", start}, {"endMs", end}});
    }
    return {{"items", items}};
  }
  auto raw = sensevoice::decode(r, w.get(), [] {}, [] {});
  if (!raw) throw std::runtime_error("decode failed");
  auto result = json::parse(raw.get());
  const auto &times = result.at("timestamps");
  const auto &tokens = result.at("tokens");
  int duration = w->num_samples / 16;
  int left = q.at("ownedStartMs"), right = std::min(duration, q.at("ownedEndMs").get<int>());
  json items = json::array(), annotations = json::array();
  sensevoice::Groups groups(left, right);
  std::string group;
  auto emit = [&](int start, int end) {
    const char *space = " \r\n\t\f\v";
    group.erase(group.find_last_not_of(space) + 1);
    group.erase(0, group.find_first_not_of(space));
    items.push_back({{"text", group}, {"startMs", start}, {"endMs", end}});
    group.clear();
  };
  for (size_t i = 0; i < std::min(tokens.size(), times.size()); ++i) {
    const auto &token = tokens[i].get_ref<const std::string &>();
    if (groups.accept(times[i].get<double>(), token.find_first_not_of(" \r\n\t\f\v") == std::string::npos, emit))
      group += token;
  }
  groups.finish(emit);
  if (times.empty() && left == 0 && right == duration && !result.value("text", "").empty())
    items.push_back({{"text", result["text"]}, {"startMs", 0}, {"endMs", right}});
  auto emotion = result.value("emotion", "");
  emotion.erase(std::remove_if(emotion.begin(), emotion.end(), [](char c) {
    return c == '<' || c == '|' || c == '>';
  }), emotion.end());
  for (char &c : emotion) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  static const std::set<std::string> known{"happy","sad","angry","fearful","disgusted","surprised"};
  if (!items.empty() && known.count(emotion))
    annotations.push_back({{"kind","emotion"},{"value",emotion},{"startMs",left},{"endMs",right}});
  return {{"items", items}, {"annotations", annotations}};
}

#ifdef _WIN32
int wmain(int argc, wchar_t **argv) {
#else
int main(int argc, char **argv) {
#endif
#ifdef HATECUT_DIRECTML
  if (argc == 2 && fs::path(argv[1]) == "--providers") {
    char **providers = nullptr;
    int count = 0;
    auto api = speech_onnx::o;
    if (!api) return 2;
    speech_onnx::ok(api->GetAvailableProviders(&providers, &count));
    bool found = false;
    for (int i = 0; i < count; ++i) {
      if (std::string(providers[i]) == "DmlExecutionProvider") found = true;
    }
    speech_onnx::ok(api->ReleaseAvailableProviders(providers, count));
    if (found) std::cout << "DirectML" << std::endl;
    return found ? 0 : 2;
  }
#endif
  if (argc != 3) return 2;
  const fs::path mode(argv[1]);
  bool punctuation = mode == "punctuate" || mode == "--check-punctuate";
  bool vad = mode == "vad" || mode == "--check-vad";
  bool check = mode == "--check-vad" || mode == "--check-punctuate" || mode == "--check" || mode == "--check-align";
  bool alignment = mode == "align" || mode == "--check-align";
  if (!check && !vad && !punctuation && !alignment && mode != "transcribe") return 2;
  std::error_code error;
  fs::current_path(argv[2], error);
  if (error) return 2;
  // ASR and alignment can overlap in the shared Rust pipeline.
  unsigned cores = std::thread::hardware_concurrency();
  speech_bench::Trial trial;
  int threads = trial.threads(cores ? std::clamp(int(cores / 2), 1, 4) : 4);
  auto config = sensevoice::config();
  config.model_config.num_threads = threads;
#ifdef HATECUT_DIRECTML
  if (punctuation || vad || !speech_dml::select()) return 2;
  config.model_config.provider = "directml";
#endif
  std::unique_ptr<speech_onnx::Session> align;
  if (vad) align = std::make_unique<speech_onnx::Session>(ORT_TSTR("vad.onnx"), 1);
  if (alignment) align = std::make_unique<speech_onnx::Session>(ORT_TSTR("align.onnx"), threads);
  auto pc = speech_punctuation::config();
  auto p = punctuation ? SherpaOnnxCreateOfflinePunctuation(&pc) : nullptr;
  auto r = vad || alignment || punctuation ? nullptr : SherpaOnnxCreateOfflineRecognizer(&config);
  if (!r && !align && !p) return 2;
  if (!vad) trial.loaded(punctuation ? "punctuate" : alignment ? "align" : "transcribe",
               punctuation ? 1 : threads);
  std::string line;
  while (!check && std::getline(std::cin, line)) {
    try {
      auto q = json::parse(line);
      if (p) {
        if (q.at("op") != "punctuate") throw std::runtime_error("unsupported operation");
        auto text = q.at("text").get<std::string>();
        auto output = speech_punctuation::predict(p, text.c_str());
        if (!output) throw std::runtime_error("punctuation failed");
        std::cout << json{{"text", output.get()}}.dump() << std::endl;
      } else {
        auto reply = infer(r, align.get(), vad, q);
#ifdef HATECUT_DIRECTML
        reply["adapter"] = speech_dml::adapter;
#endif
        std::cout << reply.dump() << std::endl;
      }
    } catch (const std::exception &) {
      std::cout << R"({"error":"Speech input or inference failed"})" << std::endl;
    }
  }
  if (p) SherpaOnnxDestroyOfflinePunctuation(p);
  if (r) SherpaOnnxDestroyOfflineRecognizer(r);
}
