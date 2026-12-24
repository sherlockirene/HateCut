$ErrorActionPreference = 'Stop'
$work = Join-Path $env:RUNNER_TEMP 'native-asr'
$out = Join-Path $PWD 'src-tauri/target/PodcastSpeech'
New-Item -ItemType Directory -Force -Path $work,$out | Out-Null
function Get-VerifiedFile($Url, $Path, $Digest) {
  if (!(Test-Path $Path)) { Invoke-WebRequest $Url -OutFile $Path -MaximumRetryCount 2 }
  if ((Get-FileHash $Path -Algorithm SHA256).Hash -ne $Digest) { throw "Checksum mismatch: $Path" }
}
$inputs = Get-Content "$PSScriptRoot/inputs.lock.json" -Raw | ConvertFrom-Json
Get-VerifiedFile $inputs.ortHeader.url "$work/ort.h" $inputs.ortHeader.sha256
$sherpa = 'https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v1.13.4'
$json = 'https://raw.githubusercontent.com/nlohmann/json/v3.12.0'
$ort = 'https://raw.githubusercontent.com/microsoft/onnxruntime/v1.27.0'
Get-VerifiedFile 'https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.4/sherpa-onnx-v1.13.4-win-x64-shared-MD-Release-no-tts-lib.tar.bz2' "$work/sdk.tar.bz2" 'dec41ab3944985cce39e596cb757732f1b275720d62f117fc5afe10f51c4bf7d'
Get-VerifiedFile "$sherpa/sherpa-onnx/c-api/c-api.h" "$work/c-api.h" '587e1039cc4ee242169494f3c0ba5baecc22482341168d88d57db965e1e77fa9'
Get-VerifiedFile "$json/single_include/nlohmann/json.hpp" "$work/json.hpp" 'aaf127c04cb31c406e5b04a63f1ae89369fccde6d8fa7cdda1ed4f32dfc5de63'
Get-VerifiedFile "$json/LICENSE.MIT" "$out/json-LICENSE" '46a65cffd1ea955132d95a8dd921640714a8d6b537d2e4e482d31145ae95b603'
Get-VerifiedFile "$sherpa/LICENSE" "$out/sherpa-LICENSE" 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
Get-VerifiedFile "$ort/LICENSE" "$out/ort-LICENSE" '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c'
Get-VerifiedFile "$ort/ThirdPartyNotices.txt" "$out/ort-ThirdPartyNotices.txt" '0e07b95f3a8d6230037707c5c4a2b554d12c4cb67369669ac255635528ffcee2'
foreach ($name in 'silero-vad-LICENSE','faster-whisper-LICENSE') {
  $notice = $inputs.runtimeNotices.$name
  Get-VerifiedFile $notice.url "$out/$name" $notice.sha256
}
tar -xf "$work/sdk.tar.bz2" -C $work --strip-components 1
if ($LASTEXITCODE) { throw 'SDK extraction failed' }
$vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'MSVC x64 missing' }
@"
@echo off
call "$vs\VC\Auxiliary\Build\vcvars64.bat" || exit /b 1
cl /nologo /std:c++17 /utf-8 /EHsc /O2 /MD /DNOMINMAX /DSHERPA_ONNX_BUILD_SHARED_LIBS /I"$work" "$PSScriptRoot\windows-worker.cpp" "$work\lib\sherpa-onnx-c-api.lib" "$work\lib\onnxruntime.lib" /Fo"$work\worker.obj" /Fe"$out\podcast-speech.exe"
"@ | Set-Content "$work/build.cmd" -Encoding ascii
& "$work/build.cmd"
if ($LASTEXITCODE) { throw 'Native ASR build failed' }
foreach ($dll in 'onnxruntime.dll','onnxruntime_providers_shared.dll','sherpa-onnx-c-api.dll') {
  Copy-Item "$work/lib/$dll" $out
}
Copy-Item "$PSScriptRoot/setup-windows-asr.ps1" $out
$lock = Get-Content "$PSScriptRoot/neutral-speech.lock.json" -Raw | ConvertFrom-Json
$name = 'speech-production-0.1.0-speech-align.onnx.gz'
$file = $lock.manifests.'speech-production-0.1.1-arm64-speech.json'.files | Where-Object name -eq 'align.onnx'
if (!$file.sha256 -or !$lock.retainProduction.$name.sha256) { throw 'Missing alignment hashes' }
@{
  url = $inputs.onHold.sensevoice.url
  sha256 = $inputs.onHold.sensevoice.sha256
  align = @{
    url = "https://github.com/$($lock.repository)/releases/download/$($lock.tag)/$name"
    packed = $lock.retainProduction.$name.sha256
    sha256 = $file.sha256
  }
} | ConvertTo-Json -Depth 4 | Set-Content "$out/model.json" -Encoding utf8
