param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP "HateCut test $PID"
if (Test-Path $root) { throw 'Expected a clean install directory' }
function Invoke-Setup([string]$File, [string[]]$Options) {
  $process = Start-Process -FilePath $File -ArgumentList $Options -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "$File exited with $($process.ExitCode)" }
}
# Snapshot descendants, including WebView2. Do not count unrelated browser processes.
function Get-DesktopTree([int]$RootId) {
  $all = @(Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,CreationDate,KernelModeTime,UserModeTime,WorkingSetSize)
  $nodes = @{}
  foreach ($item in $all) {
    if ($item.ProcessId -eq $RootId) { $nodes[$RootId] = $item }
  }
  if (!$nodes.Count) { throw 'Desktop process missing' }
  do {
    $before = $nodes.Count
    foreach ($item in $all) {
      $parent = $nodes[[int]$item.ParentProcessId]
      if ($parent -and $parent.CreationDate -le $item.CreationDate) {
        $nodes[[int]$item.ProcessId] = $item
      }
    }
  } while ($nodes.Count -gt $before)
  return $nodes
}
function Measure-DesktopIdle($Desktop, [int]$Seconds) {
  $desktop.Refresh()
  $first = Get-DesktopTree $desktop.Id
  $cpu = $desktop.TotalProcessorTime
  $idle = [Diagnostics.Stopwatch]::StartNew()
  Start-Sleep -Seconds $Seconds
  $desktop.Refresh()
  if ($desktop.HasExited -or !$desktop.Responding) { throw 'Desktop stopped responding while idle' }
  $idle.Stop()
  $mainCpu = $desktop.TotalProcessorTime - $cpu
  $last = Get-DesktopTree $desktop.Id
  $webTicks = 0L
  $webBytes = 0L
  $ticks = 0L
  $bytes = 0L
  foreach ($key in $last.Keys) {
    $item = $last[$key]
    $bytes += [long]$item.WorkingSetSize
    $delta = [long]$item.KernelModeTime + [long]$item.UserModeTime
    $prior = $first[$key]
    if ($prior -and $prior.CreationDate -eq $item.CreationDate) {
      $delta -= [long]$prior.KernelModeTime + [long]$prior.UserModeTime
    }
    $ticks += $delta
    if ($item.Name -eq 'msedgewebview2.exe') {
      $webTicks += $delta
      $webBytes += [long]$item.WorkingSetSize
    }
  }
  return @{
    webViewCpuMs = [math]::Round($webTicks / 10000, 1)
    webViewWorkingMiB = [math]::Round($webBytes / 1MB, 1)
    idleMs = $idle.ElapsedMilliseconds
    cpuMs = [math]::Round($mainCpu.TotalMilliseconds)
    treeCpuMs = [math]::Round($ticks / 10000, 1)
    treeWorkingMiB = [math]::Round($bytes / 1MB, 1)
    treeProcesses = $last.Count
    workingMiB = [math]::Round($desktop.WorkingSet64 / 1MB, 1)
  }
}
Invoke-Setup $Installer @('/S', "/D=$root")
$originalPath = $env:PATH
$desktop = $null
try {
  python -X utf8 "$PSScriptRoot/test_windows_edit.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac"
  if ($LASTEXITCODE) { throw 'Installed edit regression failed' }
  & "$root/PodcastSpeech/setup-windows-asr.ps1" -Root "$env:RUNNER_TEMP/本地 模型" -Output "$env:RUNNER_TEMP/asr.json" -Archive "$env:RUNNER_TEMP/语音 归档.tar.bz2" -AlignArchive "$env:RUNNER_TEMP/对齐 模型.onnx.gz"
  python -X utf8 "$PSScriptRoot/test_windows_asr.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac" "$env:RUNNER_TEMP/asr.json" "$root/PodcastMedia/ffmpeg.exe"
  if ($LASTEXITCODE) { throw 'Installed CPU transcription failed' }
  function Invoke-SpeechComponent([string]$Operation) {
    $reply = & "$root/podcastctl.exe" components $Operation --id speech | ConvertFrom-Json
    if ($LASTEXITCODE -or !$reply.ok) { throw "Component $Operation failed: $($reply.error.message)" }
    if ($Operation -eq 'list') {
      $models = @($reply.result.models)
      if ($models.Count -ne 3 -or ($models.id -join ',') -ne 'sensevoice,align,punctuate') { throw 'Unexpected model list' }
      foreach ($model in $models) {
        if (!$model.available.version -or !$model.available.urls -or $model.available.download -le 0) {
          throw "Missing model details for $($model.id)"
        }
      }
    }
    return $reply.result.windowsSpeech
  }
  if ((Invoke-SpeechComponent list).installed) { throw 'Expected clean model store' }
  if (!(Invoke-SpeechComponent setup).installed) { throw 'Automatic setup failed' }
  if (!(Invoke-SpeechComponent repair).installed) { throw 'Model verification failed' }
  python -X utf8 "$PSScriptRoot/test_windows_asr.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac" --managed "$root/PodcastMedia/ffmpeg.exe"
  if ($LASTEXITCODE) { throw 'Managed model edit regression failed' }
  $report = Join-Path $env:RUNNER_TEMP 'windows-performance.json'
  python -X utf8 "$PSScriptRoot/benchmark-windows-speech.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac" "$root/PodcastMedia/ffmpeg.exe" $report
  if ($LASTEXITCODE) { throw 'Installed speech and PCM baseline failed' }
  if ((Invoke-SpeechComponent remove).installed -or (Invoke-SpeechComponent list).installed) {
    throw 'Managed model removal failed'
  }
  $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
  $demo = "$root\intro-demo\recording.flac"
  & "$root\podcastctl.exe" --help
  if ($LASTEXITCODE) { throw 'Installed CLI failed' }
  & "$root\podcastctl.exe" media probe --input $demo
  if ($LASTEXITCODE) { throw 'Bundled media probe failed' }
  & "$root\PodcastMedia\ffmpeg.exe" -v error -i $demo -t 1 -f wav "$root\decode.wav"
  if ($LASTEXITCODE -or (Get-Item "$root\decode.wav").Length -le 80) { throw 'Decode failed' }
  Remove-Item "$root\decode.wav"
  $startup = [Diagnostics.Stopwatch]::StartNew()
  $desktop = Start-Process -FilePath "$root\podcast-desktop.exe" -PassThru
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 1
    $desktop.Refresh()
    if ($desktop.HasExited) { throw 'Desktop exited early' }
    if ($desktop.MainWindowHandle -ne 0 -and $desktop.Responding) { break }
  }
  if ($i -eq 60) { throw 'Installed desktop did not respond' }
  $startup.Stop()
  $metrics = Get-Content -Raw $report | ConvertFrom-Json -AsHashtable
  $metrics.desktop = Measure-DesktopIdle $desktop 5
  $metrics.desktop.startupMs = $startup.ElapsedMilliseconds
  Start-Sleep -Seconds 55
  $metrics.desktop.steady = Measure-DesktopIdle $desktop 15
  $metrics | ConvertTo-Json -Depth 9 | Set-Content $report -Encoding utf8
} finally {
  $env:PATH = $originalPath
  if ($desktop -and !$desktop.HasExited) {
    $null = $desktop.CloseMainWindow()
    if (!$desktop.WaitForExit(5000)) { $desktop.Kill($true); $desktop.WaitForExit() }
  }
  $helpers = @(Get-Process -Name 'ffmpeg','ffprobe','podcast-speech','podcastctl' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase) })
  Invoke-Setup "$root\uninstall.exe" @('/S', "_?=$root")
}
if ($helpers.Count) { throw "Installed helpers still running after exit: $($helpers.ProcessName)" }
foreach ($file in 'podcast-desktop.exe','podcastctl.exe','PodcastMedia\ffmpeg.exe','PodcastMedia\ffprobe.exe','PodcastSpeech\podcast-speech.exe','PodcastSpeech\onnxruntime.dll') {
  if (Test-Path "$root\$file") { throw "Uninstall left $file" }
}
