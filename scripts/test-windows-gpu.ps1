$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/benchmark-windows-gpu.ps1"
if ((Get-Median @(9, 4, 2)) -ne 4) { throw 'median' }
if ((Get-Backend 'DirectML · AMD' 'DirectML · AMD') -ne 'GPU') { throw 'GPU' }
if ((Get-Backend 'DirectML · AMD' 'CPU 回退') -ne 'Mixed') { throw 'mixed' }
if ((Get-Backend 'CPU 回退' 'CPU 回退') -ne 'Fallback') { throw 'fallback' }
if ((Get-Backend 'CPU' $null) -ne 'Unknown') { throw 'missing' }
if ((Get-LoadTime 'HC_MODEL align 4 127' 'align') -ne 127) { throw 'telemetry' }
$fixture = Join-Path ([IO.Path]::GetTempPath()) ("测试 GPU " + [guid]::NewGuid())
$real = Join-Path $fixture 'original/windows-speech'
[void][IO.Directory]::CreateDirectory($real)
[IO.File]::WriteAllText("$real/win-speech.active",'win-speech-abc')
function Invoke-BenchCli($Label,$Seconds,$Options) {
  $script:lastMs = 10
  $script:trace = "HC_MODEL align 4 12`nHC_MEDIA pcm_file"
  if ($Options[0] -eq 'storage') {
    $root = if ($profileEnv.USERPROFILE -and !$noIsolation) { $profileEnv.USERPROFILE } else { "$fixture/original" }
    return @{items=@(@{id='components';paths=@($root)})}
  }
  if (!$profileEnv.USERPROFILE) { throw 'unisolated operation' }
  $script:scratch = $profileEnv.USERPROFILE
  switch ($Options[1]) {
    'setup' { return @{windowsSpeech=@{installed=$true;inference=@{device='auto'}}} }
    'select' {
      $script:choice = $Options[3]
      return @{windowsSpeech=@{inference=@{device=$script:choice}}}
    }
    'probe' { return @{durationUs=60000000} }
    'from-audio' { return @{path=$Options[5];state='queued'} }
    'list' {
      $a = if ($script:choice -eq 'directml') { 'DirectML · <test>' } else { 'CPU' }
      $b = if ($forceFallback -and $script:choice -eq 'directml') { 'CPU 回退' } else { $a }
      return @{windowsSpeech=@{inference=@{transcribe=$a;align=$b}}}
    }
  }
  if ($Options[2] -eq 'speech') {
    if ($interrupt -and $Number -eq 2) { throw 'stop fixture' }
    $script:lastMs = if ($script:choice -eq 'directml') { 1000 } else { 2000 }
    return @{transcription=@{done=1};alignment=@{done=1};punctuation=@{done=1}}
  }
  if ($Options[2] -eq 'timeline') { return @{words=@([pscustomobject]@{text='private transcript'})} }
  throw "Unexpected $Label"
}
try {
  foreach ($forceFallback in $false,$true) {
    $out = "$fixture/report-$forceFallback"
    Start-Comparison 'cli' 'private.wav' $out 'cpu <gpu>'
    $raw = Get-Content -Raw -LiteralPath "$out/results.json"
    $report = $raw | ConvertFrom-Json
    if ($raw -match 'private|original' -or $report.rounds.Count -ne 6 -or (Test-Path -LiteralPath $scratch)) { throw 'privacy or cleanup' }
    if ($forceFallback -and $null -ne $report.speedup) { throw 'misleading speedup' }
    if (!$forceFallback -and $report.speedup -ne 2) { throw 'speedup' }
    if ((Get-Content -Raw -LiteralPath "$out/report.html") -match '<test>|<gpu>') { throw 'html escape' }
    if (@(Import-Csv -LiteralPath "$out/results.csv").Count -ne 6) { throw 'csv' }
  }
  $interrupt=$true
  try { Start-Comparison 'cli' 'private.wav' "$fixture/partial" 'cpu'; throw 'missing failure' }
  catch { if ($_.Exception.Message -ne 'stop fixture') { throw } }
  if ((Test-Path -LiteralPath $scratch) -or !(Test-Path -LiteralPath "$fixture/partial/report.html")) { throw 'partial' }
  $noIsolation=$true
  try { Start-Comparison 'cli' 'private.wav' "$fixture/fail" 'cpu'; throw 'missing isolation check' }
  catch { if ($_.Exception.Message -notlike '*无法隔离*') { throw } }
  Write-Host 'PASS'
} finally { Remove-Item -LiteralPath $fixture -Recurse -Force }
