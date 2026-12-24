$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/windows-step.ps1"
$hostExe = (Get-Process -Id $PID).Path
$result = Invoke-Step 'argument check' 15 $hostExe -NoProfile -Command '[Console]::WriteLine("中文 路径")'
if ($result.Trim() -ne '中文 路径') { throw 'Output capture failed' }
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
$launch = 'import subprocess,sys; subprocess.Popen([sys.executable,"-c","import time; time.sleep(6)"],stdout=sys.stdout,stderr=sys.stderr)'
try {
  Invoke-Step 'pipe check' 10 $python -c $launch
  throw 'Inherited output pipe went undetected'
} catch {
  if (!$_.Exception.Message.Contains('[pipe check] output timeout')) { throw }
}
Write-Host 'OK [process and pipe timeout checks]'
