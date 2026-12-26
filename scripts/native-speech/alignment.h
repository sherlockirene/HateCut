#pragma once
#include "ort.h"
#ifdef HATECUT_DIRECTML
#include "directml.h"
#endif
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <numeric>
#include <utility>
#include <vector>

namespace speech_onnx {
inline const auto *o = OrtGetApiBase()->GetApi(ORT_API_VERSION);
inline void ok(OrtStatus *s) {
  if (s) {
    std::fprintf(stderr, "%s\n", o->GetErrorMessage(s));
    o->ReleaseStatus(s);
    std::exit(1);
  }
}

// A worker owns one session, reused across JSON Lines requests.
class Session {
  OrtEnv *env;
  OrtSessionOptions *opts;
  OrtSession *session;
  OrtMemoryInfo *mem;
public:
  Session(const ORTCHAR_T *path, int threads) {
    ok(o->CreateEnv(ORT_LOGGING_LEVEL_ERROR, "podcast", &env));
    ok(o->CreateSessionOptions(&opts));
    ok(o->SetIntraOpNumThreads(opts, threads));
#ifdef HATECUT_DIRECTML
    ok(o->DisableMemPattern(opts));
    ok(o->SetSessionExecutionMode(opts, ORT_SEQUENTIAL));
    ok(OrtSessionOptionsAppendExecutionProvider_DML(opts, speech_dml::device));
#endif
    ok(o->CreateSession(env, path, opts, &session));
    ok(o->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &mem));
  }
  Session(const Session &) = delete;
  Session &operator=(const Session &) = delete;
  ~Session() {
    o->ReleaseMemoryInfo(mem);
    o->ReleaseSession(session);
    o->ReleaseSessionOptions(opts);
    o->ReleaseEnv(env);
  }

  std::vector<float> run(std::vector<float> &x, bool vad = false) {
    OrtValue *in[3] = {}, *out = nullptr;
    auto tensor = [&](int i, std::vector<float> &v, std::vector<int64_t> shape) {
      ok(o->CreateTensorWithDataAsOrtValue(mem, v.data(), v.size() * sizeof(float),
          shape.data(), shape.size(), ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &in[i]));
    };
    std::vector<float> h, c;
    if (vad) {
      h.resize(128);
      c.resize(128);
      tensor(0, x, {static_cast<int64_t>(x.size() / 576), 576});
      tensor(1, h, {1, 1, 128});
      tensor(2, c, {1, 1, 128});
    } else {
      tensor(0, x, {static_cast<int64_t>(x.size())});
    }
    const char *names[] = {vad ? "input" : "audio", "h", "c"};
    OrtAllocator *alloc;
    ok(o->GetAllocatorWithDefaultOptions(&alloc));
    char *name;
    ok(o->SessionGetOutputName(session, 0, alloc, &name));
    const char *output = name;
    ok(o->Run(session, nullptr, names, in, vad ? 3 : 1, &output, 1, &out));
    float *y;
    ok(o->GetTensorMutableData(out, reinterpret_cast<void **>(&y)));
    OrtTensorTypeAndShapeInfo *info;
    ok(o->GetTensorTypeAndShape(out, &info));
    size_t len;
    ok(o->GetTensorShapeElementCount(info, &len));
    std::vector<float> values(y, y + len);
    for (auto v : in) if (v) o->ReleaseValue(v);
    o->ReleaseValue(out);
    o->ReleaseTensorTypeAndShapeInfo(info);
    alloc->Free(alloc, name);
    return values;
  }
};

inline std::vector<std::pair<int,int>> boundaries(const float *y, size_t len, int count) {
  if (!count || len == 0) return {};
  float total = std::accumulate(y, y + len, 0.f);
  if (!(total > 0)) return {};
  float scale = (count + 1) / total, sum = 0;
  std::vector<int> f;
  // Match FunASR CIF threshold and -1.5 frame offset.
  for (int i = 0; i < len; i++) {
    sum += y[i] * scale;
    if (sum >= .9999f) {
      f.push_back(i * 20 - 30);
      sum -= .9999f;
    }
  }
  if (f.size() != count + 1) return {};
  std::vector<std::pair<int,int>> result;
  for (int i = 1; i < f.size(); i++) {
    int b = f[i - 1], e = std::min(b + 240, f[i]);
    if (i + 1 == f.size() && e == f[i])
      e = (int(len) * 20 - f[i] > 100) ? (int(len) * 20 + f[i]) / 2 : int(len) * 20;
    if (e <= std::max(0, b)) return {};
    result.emplace_back(std::max(0, b), e);
  }
  return result;
}
}
