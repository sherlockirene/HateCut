$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/windows-step.ps1"
$hostExe = (Get-Process -Id $PID).Path
$result = Invoke-Step 'argument check' 15 $hostExe -NoProfile -Command '[Console]::WriteLine("中文 路径")'
if ($result.Trim() -ne '中文 路径') { throw 'Output capture failed' }
# Reproduce the installed model setup invocation, including -File and named
# arguments that could otherwise bind to the wrapper instead of the child.
$folder = [IO.Directory]::CreateTempSubdirectory('语音 参数 ')
try {
  $scriptPath = Join-Path $folder.FullName '模型 准备.ps1'
  @'
param([string]$Root, [string]$Output, [string]$Archive, [string]$AlignArchive)
@($Root, $Output, $Archive, $AlignArchive) | ConvertTo-Json -Compress
'@ | Set-Content -LiteralPath $scriptPath -Encoding utf8
  $reply = Invoke-Step 'model setup arguments' 15 $hostExe -NoProfile -File $scriptPath -Root '本地 模型' -Output '配置.json' -Archive '语音 归档.tar.bz2' -AlignArchive '对齐 模型.onnx.gz' | ConvertFrom-Json
  if (($reply -join '|') -ne '本地 模型|配置.json|语音 归档.tar.bz2|对齐 模型.onnx.gz') {
    throw 'Model setup arguments changed'
  }
} finally {
  $folder.Delete($true)
}
foreach ($case in @(
  @{name='failure check'; limit=15; command='exit 7'; expected='exit 7'},
  @{name='timeout check'; limit=1; command='Start-Sleep 30'; expected='process timeout'}
)) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  try {
    Invoke-Step $case.name $case.limit $hostExe -NoProfile -Command $case.command
    throw 'Expected child failure'
  } catch {
    if (!$_.Exception.Message.Contains($case.expected) -or !$_.Exception.Message.Contains($case.name)) { throw }
  }
  if ($watch.Elapsed.TotalSeconds -gt ($case.limit + 7)) { throw 'Child exceeded cleanup budget' }
}
# A short-lived launcher leaves its output handles with a longer-lived child.
$python = (Get-Command python -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (!$python) { $python = (Get-Command python3 -CommandType Application | Select-Object -First 1).Source }
$echoArgs = 'import json,sys; print(json.dumps(sys.argv[1:]))'
$received = Invoke-Step 'CLI arguments' 10 $python -X utf8 -c $echoArgs -nostdin -n -f wav --input '测试 录音.flac' --no-speech | ConvertFrom-Json
if (($received -join '|') -ne '-nostdin|-n|-f|wav|--input|测试 录音.flac|--no-speech') {
  throw 'Media or project arguments changed'
}
$launch = 'import subprocess,sys; subprocess.Popen([sys.executable,"-c","import time; time.sleep(6)"],stdout=sys.stdout,stderr=sys.stderr)'
try {
  Invoke-Step 'pipe check' 10 $python -c $launch
  throw 'Inherited output pipe went undetected'
} catch {
  if (!$_.Exception.Message.Contains('[pipe check] output timeout')) { throw }
}
Write-Host 'OK [process and pipe timeout checks]'
