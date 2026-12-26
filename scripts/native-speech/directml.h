#pragma once
#include <windows.h>
#include <dxgi1_2.h>
#include <wrl/client.h>
#include <cstdlib>
#include <string>
#include "ort.h"

#pragma comment(lib, "dxgi.lib")
extern "C" OrtStatus *ORT_API_CALL OrtSessionOptionsAppendExecutionProvider_DML(
    OrtSessionOptions *, int) noexcept;

namespace speech_dml {
inline int device = -1;
inline std::string adapter;

// DML provider ordinals follow IDXGIFactory::EnumAdapters. Never select WARP.
// Automatic mode avoids borrowing system memory on small integrated adapters.
inline bool select() {
  using Microsoft::WRL::ComPtr;
  ComPtr<IDXGIFactory1> factory;
  if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) return false;
  const char *mode = std::getenv("HATECUT_DEVICE");
  bool explicit_gpu = mode && std::string(mode) == "directml";
  SIZE_T best = 0;
  for (UINT i = 0; ; ++i) {
    ComPtr<IDXGIAdapter1> gpu;
    if (FAILED(factory->EnumAdapters1(i, &gpu))) break;
    DXGI_ADAPTER_DESC1 desc{};
    if (FAILED(gpu->GetDesc1(&desc)) || (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) continue;
    if (!explicit_gpu && desc.DedicatedVideoMemory < (1ull << 30)) continue;
    if (device >= 0 && desc.DedicatedVideoMemory <= best) continue;
    char name[512]{};
    if (!WideCharToMultiByte(CP_UTF8, 0, desc.Description, -1, name, sizeof(name), nullptr, nullptr)) continue;
    adapter = name;
    best = desc.DedicatedVideoMemory;
    device = static_cast<int>(i);
  }
  // Also read by the pinned sherpa DirectML session in this process.
  return device >= 0 && SetEnvironmentVariableA("HATECUT_DML_INDEX", std::to_string(device).c_str());
}
}
