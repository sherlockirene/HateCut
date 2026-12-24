// JSON Lines adapter for the same local SenseVoice model as worker.mm.
#include "sensevoice.h"
#include "json.hpp"
#include <filesystem>
#include <fstream>
#include <iostream>
#include <set>
#include <cctype>

namespace fs = std::filesystem;
using json = nlohmann::json;

static json transcribe(const SherpaOnnxOfflineRecognizer *r, const json &q) {
  if (q.at("op") != "transcribe") throw std::runtime_error("unsupported operation");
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
  if (argc != 3) return 2;
  bool check = fs::path(argv[1]) == "--check";
  if (!check && fs::path(argv[1]) != "transcribe") return 2;
  std::error_code error;
  fs::current_path(argv[2], error);
  if (error) return 2;
  auto config = sensevoice::config();
  auto r = SherpaOnnxCreateOfflineRecognizer(&config);
  if (!r) return 2;
  std::string line;
  while (!check && std::getline(std::cin, line)) {
    try {
      std::cout << transcribe(r, json::parse(line)).dump() << std::endl;
    } catch (const std::exception &) {
      std::cout << R"({"error":"SenseVoice input or inference failed"})" << std::endl;
    }
  }
  SherpaOnnxDestroyOfflineRecognizer(r);
}
