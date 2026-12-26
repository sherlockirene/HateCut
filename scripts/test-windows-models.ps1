$ErrorActionPreference='Stop'
$scriptText = [IO.File]::ReadAllText("$PSScriptRoot/benchmark-windows-models.cmd")
. ([scriptblock]::Create(($scriptText -split '(?m)^:powershell\r?$',2)[1]))
$folder = Join-Path ([IO.Path]::GetTempPath()) ("模型 test " + [guid]::NewGuid())
[void][IO.Directory]::CreateDirectory($folder)
try {
  $raw = Join-Path $folder 'audio.raw'
  [IO.File]::WriteAllBytes($raw,[byte[]]::new(32000*31))
  $parts = @(Split-Pcm $raw $folder)
  if ($parts.Count -ne 3 -or $parts[2].ms -ne 1000 -or (Get-Item -LiteralPath $parts[0].path).Length -ne 480044) { throw 'PCM windows' }
  if ((Get-Percentile @(4,7,1,6,9) 0.95) -ne 9) { throw 'P95' }
  if ((Get-Percentile @(4,7,1,6,9) 0.5) -ne 6) { throw 'P50' }
  Write-Host 'PASS'
} finally { Remove-Item -LiteralPath $folder -Recurse -Force }
$folder=Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($folder)
try {
  $fail=Invoke-Model "$folder/missing.exe" $folder transcribe GPU $parts @{} $folder
  if ($fail.ok -or !$fail.error) { throw 'Missing worker counted as GPU' }
  $report=[ordered]@{schema='hatecut-models-1';seconds=31;cpuOrt='test';gpuOrt='test';runs=@($fail)}
  Save-ModelReport $report $folder
  $html=Get-Content -LiteralPath "$folder/report.html" -Raw
  if ($html -notmatch '数据不足' -or $html -match 'missing.exe') { throw 'Invalid comparison' }
  Write-Host 'PASS failure report'
} finally { Remove-Item -LiteralPath $folder -Recurse -Force }
