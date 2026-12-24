param([Parameter(Mandatory)][string]$Installer, [switch]$Performance)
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
$originalProfile = $env:USERPROFILE
$originalLocal = $env:LOCALAPPDATA
$originalRoaming = $env:APPDATA
$isolated = Join-Path $env:RUNNER_TEMP "Codex 用户 $PID"
$agent = Join-Path $isolated '.local/share/podcast-desktop/agent/podcastctl.exe'
$desktop = $null
try {
  $env:USERPROFILE = (New-Item -ItemType Directory -Path $isolated).FullName
  # SHGetKnownFolderPath verifies that the profile's known folders exist.
  $env:LOCALAPPDATA = (New-Item -ItemType Directory -Path "$isolated\AppData\Local" -Force).FullName
  $env:APPDATA = (New-Item -ItemType Directory -Path "$isolated\AppData\Roaming" -Force).FullName
  $inventory = & "$root/podcastctl.exe" storage inspect | ConvertFrom-Json
  if ($LASTEXITCODE -or !$inventory.ok -or $inventory.result.items.Count -ne 4) {
    throw "Cannot inspect isolated app storage: $($inventory.error.code) $($inventory.error.message)"
  }
  foreach ($row in $inventory.result.items) {
    $path = [IO.Path]::GetFullPath($row.paths[0])
    if (!$path.StartsWith("$env:LOCALAPPDATA\", [StringComparison]::OrdinalIgnoreCase)) {
      throw "Storage outside isolated profile: $path"
    }
  }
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
  foreach ($pass in 1,2) {
    $connected = & "$root/podcastctl.exe" agent install | ConvertFrom-Json
    if ($LASTEXITCODE -or !$connected.result.compatible -or !(Test-Path $agent)) { throw "Agent install $pass failed: $($connected.error.code)" }
  }
  $dll = "$root/PodcastSpeech/onnxruntime.dll"
  Move-Item $dll "$dll.saved"
  try {
    $broken = & $agent agent status | ConvertFrom-Json
    if ($LASTEXITCODE -or $broken.result.compatible) { throw 'Missing DLL reported as compatible' }
  } finally { Move-Item "$dll.saved" $dll }
  $healthy = & $agent agent status | ConvertFrom-Json
  if ($LASTEXITCODE -or !$healthy.result.connected) { throw 'Agent did not recover' }
  python -X utf8 "$PSScriptRoot/test_windows_asr.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac" --managed "$root/PodcastMedia/ffmpeg.exe" $agent
  if ($LASTEXITCODE) { throw 'Managed model edit regression failed' }
  $report = Join-Path $env:RUNNER_TEMP 'windows-performance.json'
  if ($Performance) {
    python -X utf8 "$PSScriptRoot/benchmark-windows-speech.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac" "$root/PodcastMedia/ffmpeg.exe" $report
    if ($LASTEXITCODE) { throw 'Installed speech and PCM baseline failed' }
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
  $clip = Join-Path $isolated '交接样本.wav'
  & "$root\PodcastMedia\ffmpeg.exe" -v error -i $demo -t 9 -ar 16000 -ac 1 $clip
  if ($LASTEXITCODE) { throw 'Failed to prepare handoff sample' }
  $pending = & "$root/podcastctl.exe" project from-audio --input $clip --output $isolated --name '后台交接' | ConvertFrom-Json
  if ($LASTEXITCODE -or $pending.result.state -ne 'queued') { throw 'Expected a queued background project' }
  $inbox = Join-Path (Split-Path $agent) 'speech-handoffs'
  $startup = [Diagnostics.Stopwatch]::StartNew()
  $cold = & $agent project from-audio --input $demo --output $isolated --name '冷启动' --no-speech | ConvertFrom-Json
  if ($LASTEXITCODE -or $cold.result.desktop.delivery -ne 'sent') { throw "Cold launch failed: $($cold | ConvertTo-Json -Compress)" }
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 1
    if (!$desktop) {
      $desktop = Get-Process -Name 'podcast-desktop' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.Replace('\\?\','') -eq "$root\podcast-desktop.exe" } | Select-Object -First 1
      if (!$desktop) { continue }
    }
    $desktop.Refresh()
    if ($desktop.HasExited) { throw 'Desktop exited early' }
    if ($desktop.MainWindowHandle -ne 0 -and $desktop.Responding -and
        !(Get-ChildItem $inbox -Filter 'speech-*.hatecut-speech-request')) { break }
  }
  if ($i -eq 60) { throw 'Installed desktop did not respond' }
  $startup.Stop()
  $hot = & $agent project from-audio --input $demo --output $isolated --name '运行中' --no-speech | ConvertFrom-Json
  if ($LASTEXITCODE -or $hot.result.desktop.delivery -ne 'received') { throw "Hot delivery failed: $($hot | ConvertTo-Json -Compress)" }
  $handoff = & $agent --project $pending.result.path speech handoff --project-id $pending.result.projectId | ConvertFrom-Json
  if ($LASTEXITCODE -or !$handoff.ok) { throw 'Speech handoff failed' }
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 1
    $reply = & "$root/podcastctl.exe" --project $pending.result.path speech status | ConvertFrom-Json
    if ($LASTEXITCODE -or !$reply.ok) { throw 'Unable to read background speech state' }
    $track = $reply.result[0]
    if ($track.failed) { throw 'Background transcription failed' }
    if ($track.transcription.done -and $track.alignment.done -and $track.punctuation.done) { break }
  }
  if ($i -eq 90) { throw 'Desktop did not finish speech handoff' }
  if ($Performance) {
    $metrics = Get-Content -Raw $report | ConvertFrom-Json -AsHashtable
    $metrics.desktop = Measure-DesktopIdle $desktop 5
    $metrics.desktop.startupMs = $startup.ElapsedMilliseconds
    Start-Sleep -Seconds 55
    $metrics.desktop.steady = Measure-DesktopIdle $desktop 15
    $metrics | ConvertTo-Json -Depth 9 | Set-Content $report -Encoding utf8
  }
  $null = $desktop.CloseMainWindow()
  if (!$desktop.WaitForExit(10000)) { throw 'Desktop did not close normally' }
  if ((Invoke-SpeechComponent remove).installed -or (Invoke-SpeechComponent list).installed) {
    throw 'Managed model removal failed'
  }
} finally {
  $env:PATH = $originalPath
  $env:USERPROFILE = $originalProfile
  $env:LOCALAPPDATA = $originalLocal
  $env:APPDATA = $originalRoaming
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
