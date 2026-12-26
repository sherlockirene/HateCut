# Invoked from build-windows-speech.ps1. Keep CPU DLL resolution independent of DirectML.
$ErrorActionPreference = 'Stop'
$gpu = "$out/directml"
$source = "$work/sherpa-onnx-1.13.4"
$ort = "$work/ort-dml"
$dml = "$work/dml"
New-Item -ItemType Directory -Force -Path $gpu,$ort,$dml | Out-Null

# Download SDKs from Microsoft only at build time. Never publish the standalone DirectML SDK.
Get-VerifiedFile 'windows-directml-sherpa-1.13.4-sources.tar' "$work/sources.tar" 'e039376b63d6230e2d745894eefe4b4fbf63e853e043e5a2df99fb95dc55dcfb'
Get-VerifiedFile 'windows-directml-sherpa-1.13.4-math.tar' "$work/math.tar" '281a8bfb1a4ce7b77d025daa1da978784dbd351a155a94630961653233e7f38d'
tar -xf "$work/math.tar" -C $work
if ($LASTEXITCODE) { throw 'Missing Eigen and OpenFst inputs' }
function Get-NugetInput($Name, $Version, $Hash, $Target) {
  $file = "$Name.$Version.nupkg"
  Get-VerifiedFile $file "$work/$file" $Hash "https://api.nuget.org/v3-flatcontainer/$Name/$Version/$file"
  if ($Name -eq 'microsoft.ai.directml') {
    tar -xf "$work/$file" -C $Target bin/x64-win include LICENSE.txt LICENSE-CODE.txt ThirdPartyNotices.txt
  } else {
    tar -xf "$work/$file" -C $Target
  }
  if ($LASTEXITCODE) { throw "Failed to unpack $file" }
}
Get-NugetInput microsoft.ml.onnxruntime.directml 1.20.1 '6763468507b7cfc777b1334b3e174c11a540ddacb7bd4354bc2e0ec89e56eec2' $ort
Get-NugetInput microsoft.ai.directml 1.15.2 '9f07482559087088a4dba4ae76eeeee1fad3f7077a92ccfbdb439c6bc2964c09' $dml

tar -xf "$work/sources.tar" -C $work
if ($LASTEXITCODE) { throw 'Missing DirectML build inputs' }
tar -xf "$work/sherpa-onnx-1.13.4.tar.gz" -C $work
if ($LASTEXITCODE) { throw 'Missing sherpa source' }
# CMake verifies every nested archive with the upstream project's pinned SHA256.
Copy-Item "$work/*.tar.gz","$work/kissfft-*.zip" $source -Force
# sherpa defaults to adapter 0 and silently accepts a failed provider. Propagate failure
# out of this isolated worker so Rust can replay on the original CPU runtime.
$session = "$source/sherpa-onnx/csrc/session.cc"
$code = Get-Content -Raw $session
$ordinal = 'int32_t device_id = 0;'
$failure = 'SHERPA_ONNX_LOGE("Failed to enable DirectML: %s. Fallback to cpu", msg);'
if (!$code.Contains($ordinal) -or !$code.Contains($failure)) { throw 'Unexpected sherpa DirectML implementation' }
$code = $code.Replace($ordinal, 'char index_text[16]{}; if (!GetEnvironmentVariableA("HATECUT_DML_INDEX", index_text, 16)) std::exit(1); int32_t device_id = std::atoi(index_text);')
$code = $code.Replace($failure, 'SHERPA_ONNX_LOGE("DirectML: %s", msg); std::exit(1);')
Set-Content $session ("#include <cstdlib>`n" + $code) -Encoding utf8NoBOM
$build = "$work/dml-build"
# Match the CPU worker's selected installation even on multi-version runners.
$capabilities = cmake -E capabilities | ConvertFrom-Json
$generator = $capabilities.generators.name | Where-Object { $_ -like "Visual Studio $vsMajor *" } | Select-Object -First 1
if (!$generator) { throw "CMake $($capabilities.version.string) has no generator for Visual Studio $vsMajor at $vs" }
Write-Host "DirectML x64: $generator ($vs)"
$cmakeArgs = @(
  '-G',$generator,'-A','x64',"-DCMAKE_GENERATOR_INSTANCE=$vs",'-DCMAKE_POLICY_VERSION_MINIMUM=3.5',
  # sherpa 1.13.4 puts Debug after DLL for multi-config generators. Keep /MD like the worker.
  '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded$<$<CONFIG:Debug>:Debug>DLL',
  '-DCMAKE_TRY_COMPILE_CONFIGURATION=Release',
  '-DSHERPA_ONNX_ENABLE_DIRECTML=ON','-DSHERPA_ONNX_USE_STATIC_CRT=OFF','-DBUILD_SHARED_LIBS=ON',
  '-DSHERPA_ONNX_ENABLE_TTS=OFF','-DSHERPA_ONNX_ENABLE_SPEAKER_DIARIZATION=OFF',
  '-DSHERPA_ONNX_ENABLE_PORTAUDIO=OFF','-DSHERPA_ONNX_ENABLE_WEBSOCKET=OFF',
  '-DSHERPA_ONNX_ENABLE_BINARY=OFF','-DSHERPA_ONNX_BUILD_C_API_EXAMPLES=OFF',
  '-DSHERPA_ONNX_USE_PRE_INSTALLED_ONNXRUNTIME_IF_AVAILABLE=OFF',
  "-DFETCHCONTENT_SOURCE_DIR_ONNXRUNTIME=$($ort.Replace('\','/'))", "-DFETCHCONTENT_SOURCE_DIR_DIRECTML=$($dml.Replace('\','/'))",
  '-DCMAKE_CXX_FLAGS=/EHsc /MP3 /DNOMINMAX'
)
cmake -S $source -B $build @cmakeArgs
if ($LASTEXITCODE) { throw 'DirectML configuration failed' }
cmake --build $build --config Release --target sherpa-onnx-c-api --parallel 2
if ($LASTEXITCODE) { throw 'DirectML provider build failed' }
Copy-Item "$build/bin/Release/sherpa-onnx-c-api.dll","$ort/runtimes/win-x64/native/onnxruntime.dll","$dml/bin/x64-win/DirectML.dll" $gpu
Copy-Item "$ort/LICENSE","$ort/ThirdPartyNotices.txt","$dml/LICENSE.txt","$dml/LICENSE-CODE.txt" $gpu
Copy-Item "$dml/ThirdPartyNotices.txt" "$gpu/DirectML-ThirdPartyNotices.txt"
@"
@echo off
call "$vs\VC\Auxiliary\Build\vcvars64.bat" || exit /b 1
cl /nologo /std:c++17 /utf-8 /EHsc /O2 /MD /DNOMINMAX /DHATECUT_DIRECTML /DSHERPA_ONNX_BUILD_SHARED_LIBS /I"$work" "$PSScriptRoot\windows-worker.cpp" "$work\lib\sherpa-onnx-c-api.lib" "$ort\runtimes\win-x64\native\onnxruntime.lib" /Fo"$work\dml.obj" /Fe"$gpu\podcast-speech.exe"
"@ | Set-Content "$work/dml.cmd" -Encoding ascii
& "$work/dml.cmd"
if ($LASTEXITCODE) { throw 'GPU worker compilation failed' }
& "$gpu/podcast-speech.exe" --providers
if ($LASTEXITCODE) { throw 'DirectML provider unavailable in bundled runtime' }
