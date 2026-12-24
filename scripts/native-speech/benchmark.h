#pragma once
#include <chrono>
#include <cstdio>
#include <cstdlib>

namespace speech_bench {
// Both adapters accept the same explicit benchmark override. Production
// defaults and the separate macOS diagnostic builds keep their own policies.
struct Trial {
  const char *value = std::getenv("HATECUT_BENCH_THREADS");
  std::chrono::steady_clock::time_point start = std::chrono::steady_clock::now();

  int threads(int fallback) const {
    if (value && (*value == '1' || *value == '2' || *value == '4') && !value[1])
      return *value - '0';
    return fallback;
  }

  void loaded(const char *lane, int count) const {
    if (!value) return;
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - start).count();
    std::fprintf(stderr, "HC_MODEL %s %d %lld\n", lane, count, static_cast<long long>(ms));
    std::fflush(stderr);
  }
};
}
