# Installed beside podcast-speech.exe. No Python or administrator rights required.
param([string]$Root = "$env:LOCALAPPDATA\HateCut\speech", [string]$Output, [string]$Archive,
      [string]$AlignArchive, [switch]$AsrOnly)
$ErrorActionPreference = 'Stop'
if (!$Output) {
  $base = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { $env:APPDATA }
  $Output = Join-Path $base 'podcast-desktop/speech.json'
}
if (Test-Path -LiteralPath $Output) { throw "Existing configuration preserved: $Output" }
$worker = Join-Path $PSScriptRoot 'podcast-speech.exe'
$lock = Get-Content "$PSScriptRoot/model.json" -Raw | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path $Root | Out-Null
$Root = (Resolve-Path -LiteralPath $Root).Path
if (!$Archive) { $Archive = Join-Path $Root 'sensevoice-20240717.tar.bz2' }
$dir = Join-Path $Root ("sensevoice-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
try {
  if (!(Test-Path -LiteralPath $Archive)) {
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -Uri $lock.url -OutFile "$dir/model.download"
    Move-Item -LiteralPath "$dir/model.download" -Destination $Archive
  }
  # Windows tar can lose Unicode in both -C and -f arguments. Let PowerShell
  # set the working directory and verify the exact copy we will extract.
  $localArchive = Join-Path $dir 'model.tar.bz2'
  Copy-Item -LiteralPath $Archive -Destination $localArchive
  if ((Get-FileHash -LiteralPath $localArchive -Algorithm SHA256).Hash -ne $lock.sha256) {
    throw "Model checksum mismatch: $Archive"
  }
  Push-Location -LiteralPath $dir
  try {
    tar.exe -xf model.tar.bz2 --strip-components 1 '*/model.int8.onnx' '*/tokens.txt'
    if ($LASTEXITCODE) { throw 'Model extraction failed' }
  } finally {
    Pop-Location
  }
  Remove-Item -LiteralPath $localArchive
  & $worker --check $dir
  if ($LASTEXITCODE -ne 0) { throw 'Model loading failed' }
  $config = @{asrOnly=$true; transcribe=@{program=$worker; args=@('transcribe',$dir); model="SenseVoiceSmall INT8 / sherpa-onnx 1.13.4 / $($lock.sha256)"}}
  if (!$AsrOnly) {
    if (!$AlignArchive) { $AlignArchive = Join-Path $Root 'fa-zh-0.1.0.onnx.gz' }
    if (!(Test-Path -LiteralPath $AlignArchive)) {
      $ProgressPreference = 'SilentlyContinue'
      Invoke-WebRequest -UseBasicParsing -Uri $lock.align.url -OutFile "$dir/align.download"
      Move-Item -LiteralPath "$dir/align.download" -Destination $AlignArchive
    }
    if ((Get-FileHash -LiteralPath $AlignArchive -Algorithm SHA256).Hash -ne $lock.align.packed) {
      throw "Alignment archive checksum mismatch: $AlignArchive"
    }
    $packed = [IO.File]::OpenRead((Resolve-Path -LiteralPath $AlignArchive).Path)
    try {
      $gzip = [IO.Compression.GZipStream]::new($packed, [IO.Compression.CompressionMode]::Decompress)
      try {
        $target = [IO.File]::Create("$dir/align.onnx")
        try { $gzip.CopyTo($target) } finally { $target.Dispose() }
      } finally { $gzip.Dispose() }
    } finally { $packed.Dispose() }
    if ((Get-FileHash -LiteralPath "$dir/align.onnx" -Algorithm SHA256).Hash -ne $lock.align.sha256) {
      throw 'Alignment model checksum mismatch'
    }
    & $worker --check-align $dir
    if ($LASTEXITCODE -ne 0) { throw 'Alignment model loading failed' }
    $config.Remove('asrOnly')
    $config.align = @{program=$worker; args=@('align',$dir); model="fa-zh ONNX / $($lock.align.sha256)"}
  }
  $parent = Split-Path -Parent ([IO.Path]::GetFullPath($Output))
  New-Item -ItemType Directory -Path $parent -Force | Out-Null
  $temp = Join-Path $parent ([IO.Path]::GetRandomFileName())
  try {
    [IO.File]::WriteAllText($temp, ($config | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))
    [IO.File]::Move($temp, [IO.Path]::GetFullPath($Output))
  } finally {
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
  }
} catch {
  Remove-Item -LiteralPath $dir -Force -Recurse
  throw
}
Write-Host "Native CPU speech enabled. Restart HateCut. Config: $Output"
