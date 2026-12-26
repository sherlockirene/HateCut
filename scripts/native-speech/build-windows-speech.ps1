$ErrorActionPreference = 'Stop'
$work = Join-Path $env:RUNNER_TEMP 'native-asr'
$out = Join-Path $PWD 'src-tauri/target/PodcastSpeech'
New-Item -ItemType Directory -Force -Path $work,$out | Out-Null
$lock = Get-Content "$PSScriptRoot/neutral-speech.lock.json" -Raw | ConvertFrom-Json
$inputs = Get-Content "$PSScriptRoot/inputs.lock.json" -Raw | ConvertFrom-Json
$base = "https://github.com/$($lock.repository)/releases/download/$($lock.tag)"
$cache = Join-Path $env:RUNNER_TEMP 'windows-speech-inputs'
New-Item -ItemType Directory -Force -Path $cache | Out-Null
function Get-VerifiedFile($Name, $Path, $Digest, $Url = "$base/$Name") {
  if ($Digest -notmatch '^[a-f0-9]{64}$') { throw "Missing SHA256 for $Name" }
  $file = Join-Path $cache $Name
  if ((Test-Path -LiteralPath $file) -and (Get-FileHash -LiteralPath $file).Hash -eq $Digest) {
    Write-Host "Verified cached $Name"
  } else {
    Write-Host "Downloading $Url"
    $partial = "$file.part"
    try {
      Invoke-WebRequest $Url -OutFile $partial -MaximumRetryCount 3 -RetryIntervalSec 5
      if ((Get-FileHash -LiteralPath $partial).Hash -ne $Digest) { throw "SHA256 mismatch: $Name" }
      Move-Item -LiteralPath $partial -Destination $file -Force
    } finally {
      if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial }
    }
  }
  Copy-Item -LiteralPath $file -Destination $Path -Force
}
# sherpa-onnx 1.13.4 SDK and C API, ONNX Runtime 1.18.0 header, nlohmann/json 3.12.0.
$prefix = 'windows-speech-1.13.4-'
Get-VerifiedFile "${prefix}ort.h" "$work/ort.h" $inputs.ortHeader.sha256
Get-VerifiedFile "${prefix}sdk.tar.bz2" "$work/sdk.tar.bz2" 'dec41ab3944985cce39e596cb757732f1b275720d62f117fc5afe10f51c4bf7d'
Get-VerifiedFile "${prefix}c-api.h" "$work/c-api.h" '587e1039cc4ee242169494f3c0ba5baecc22482341168d88d57db965e1e77fa9'
Get-VerifiedFile "${prefix}json.hpp" "$work/json.hpp" 'aaf127c04cb31c406e5b04a63f1ae89369fccde6d8fa7cdda1ed4f32dfc5de63'
Get-VerifiedFile "${prefix}json-LICENSE" "$out/json-LICENSE" '46a65cffd1ea955132d95a8dd921640714a8d6b537d2e4e482d31145ae95b603'
foreach ($name in 'sherpa-LICENSE','onnxruntime-LICENSE','onnxruntime-ThirdPartyNotices.txt','silero-vad-LICENSE','faster-whisper-LICENSE') {
  $asset = "$($lock.runtimePrefix)-$name"
  $target = $name -replace '^onnxruntime-', 'ort-'
  Get-VerifiedFile $asset "$out/$target" $lock.runtimeCopies.$asset.sha256
}
tar -xf "$work/sdk.tar.bz2" -C $work --strip-components 1
if ($LASTEXITCODE) { throw 'SDK extraction failed' }
$instance = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -format json -utf8 | ConvertFrom-Json | Select-Object -First 1
$vs = $instance.installationPath
$vsMajor = ([version]$instance.installationVersion).Major
if (!$vs -or !$vsMajor) { throw 'MSVC x64 missing' }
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
function Get-ModelAsset($FileName) {
  $name = "speech-production-0.1.0-speech-$FileName.gz"
  $file = $lock.manifests.'speech-production-0.1.1-arm64-speech.json'.files | Where-Object name -eq $FileName
  $packed = $lock.retainProduction.$name.sha256
  if (!$file.sha256 -or !$packed) { throw "Missing hashes for $FileName" }
  return @{url="$base/$name"; packed=$packed; sha256=$file.sha256}
}
@{
  # Preserve validation of existing offline archives only.
  sha256 = $inputs.onHold.sensevoice.sha256
  model = Get-ModelAsset 'model.int8.onnx'
  tokens = Get-ModelAsset 'tokens.txt'
  align = Get-ModelAsset 'align.onnx'
} | ConvertTo-Json -Depth 4 | Set-Content "$out/model.json" -Encoding utf8
& "$PSScriptRoot/build-directml.ps1"
