param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$PreviousInstaller, [switch]$Performance)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP "HateCut test $PID"
if (Test-Path $root) { throw 'Expected a clean install directory' }
. "$PSScriptRoot/windows-step.ps1"
. "$PSScriptRoot/windows-upgrade.ps1"
. "$PSScriptRoot/windows-release.ps1"
$version = (Get-Content -Raw "$PSScriptRoot/../package.json" | ConvertFrom-Json).version
if ([version]$version -le [version]'0.1.31') { throw 'Upgrade fixture must be older than candidate' }
$python = (Get-Command python -CommandType Application | Select-Object -First 1).Source
$pwsh = (Get-Process -Id $PID).Path
function Get-TestDesktop {
  Get-Process -Name 'podcast-desktop' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.Replace('\\?\','') -eq "$root\podcast-desktop.exe" }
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
$originalPath = $env:PATH
$originalProfile = $env:USERPROFILE
$originalLocal = $env:LOCALAPPDATA
$originalRoaming = $env:APPDATA
$isolated = Join-Path $env:RUNNER_TEMP "Codex 用户 $PID"
$agent = Join-Path $isolated '.local/share/podcast-desktop/agent/podcastctl.exe'
$failure = $null
$desktop = $null
try {
  Install-UpgradeFixture $PreviousInstaller $root
  $env:USERPROFILE = (New-Item -ItemType Directory -Path $isolated).FullName
  # SHGetKnownFolderPath verifies that the profile's known folders exist.
  $env:LOCALAPPDATA = (New-Item -ItemType Directory -Path "$isolated\AppData\Local" -Force).FullName
  $env:APPDATA = (New-Item -ItemType Directory -Path "$isolated\AppData\Roaming" -Force).FullName
  $inventory = Invoke-Step 'storage inspect' 20 "$root/podcastctl.exe" storage inspect | ConvertFrom-Json
  if (!$inventory.ok -or $inventory.result.items.Count -ne 4) {
    throw "Cannot inspect isolated app storage: $($inventory.error.code) $($inventory.error.message)"
  }
  foreach ($row in $inventory.result.items) {
    $path = [IO.Path]::GetFullPath($row.paths[0])
    if (!$path.StartsWith("$env:LOCALAPPDATA\", [StringComparison]::OrdinalIgnoreCase)) {
      throw "Storage outside isolated profile: $path"
    }
  }
  Invoke-Step 'edit regression' 120 $python -X utf8 "$PSScriptRoot/test_windows_edit.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac"
  Invoke-Step 'prepare speech models' 240 $pwsh -NoProfile -File "$root/PodcastSpeech/setup-windows-asr.ps1" -Root "$env:RUNNER_TEMP/本地 模型" -Output "$env:RUNNER_TEMP/asr.json" -Archive "$env:RUNNER_TEMP/语音 归档.tar.bz2" -AlignArchive "$env:RUNNER_TEMP/对齐 模型.onnx.gz"
  Invoke-Step 'CPU transcription' 180 $python -X utf8 "$PSScriptRoot/test_windows_asr.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac" "$env:RUNNER_TEMP/asr.json" "$root/PodcastMedia/ffmpeg.exe"
  function Invoke-SpeechComponent([string]$Operation) {
    $reply = Invoke-Step "components $Operation" 240 "$root/podcastctl.exe" components $Operation --id speech | ConvertFrom-Json
    if (!$reply.ok) { throw "Component $Operation failed: $($reply.error.message)" }
    if ($Operation -eq 'list') {
      $models = @($reply.result.models)
      if ($models.Count -ne 4 -or ($models.id -join ',') -ne 'sensevoice,align,vad,punctuate') { throw 'Unexpected model list' }
      foreach ($model in $models) {
        foreach ($url in $model.available.urls) {
          if ($url -notlike 'https://github.com/sherlockirene/HateCut/releases/download/dependencies/*') {
            throw "Unexpected model source: $url"
          }
        }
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
  $components = ($inventory.result.items | Where-Object id -eq 'components').paths[0]
  $speechDir = Join-Path $components 'windows-speech'
  $inputs = Get-Content "$PSScriptRoot/native-speech/inputs.lock.json" -Raw | ConvertFrom-Json
  $part = Join-Path $speechDir "win-speech-$($inputs.vad.sha256).part"
  $unknown = Join-Path $speechDir 'user.part'
  [IO.File]::WriteAllText($unknown, 'keep')
  [IO.File]::WriteAllText($part, 'abc')
  $view = Invoke-Step 'inspect interrupted download' 20 "$root/podcastctl.exe" storage inspect | ConvertFrom-Json
  if ($view.result.cleanableBytes -ne 3) { throw 'Incorrect resumable download size' }
  $preview = Invoke-Step 'preview downloads' 20 "$root/podcastctl.exe" storage downloads | ConvertFrom-Json
  if (!$preview.result.token -or $preview.result.bytes -ne 3) { throw 'Missing download preview' }
  $clean = Invoke-Step 'clear downloads' 20 "$root/podcastctl.exe" storage downloads --apply --id $preview.result.token | ConvertFrom-Json
  if (!$clean.result.applied -or (Test-Path $part) -or !(Test-Path $unknown) -or !(Invoke-SpeechComponent list).installed) {
    throw 'Download cleanup affected unexpected files'
  }
  $offline = (New-Item -ItemType Directory -Path "$isolated/离线 模型").FullName
  $leaf = Get-Content -LiteralPath "$speechDir/win-speech.active" -Raw
  if ($leaf -notmatch '^win-speech-[a-zA-Z0-9-]+$') { throw 'Unexpected generation' }
  foreach ($name in 'model.int8.onnx', 'tokens.txt', 'align.onnx') {
    Copy-Item -LiteralPath "$speechDir/$leaf/$name" -Destination $offline
  }
  foreach ($modelId in 'sensevoice', 'align') {
    $partial = Invoke-Step "remove $modelId" 45 "$root/podcastctl.exe" components remove --id $modelId | ConvertFrom-Json
    $others = @($partial.result.models | Where-Object { $_.id -ne $modelId -and $_.installed })
    if ($partial.result.windowsSpeech.installed -or $others.Count -ne 3) { throw "Removal affected other models: $modelId" }
    $local = Invoke-Step "offline restore $modelId" 90 "$root/podcastctl.exe" components install --id $modelId --input $offline | ConvertFrom-Json
    if (!$local.result.windowsSpeech.installed -or @($local.result.models | Where-Object installed).Count -ne 4) {
      throw "Incomplete offline restore: $modelId"
    }
  }
  $withoutVad = Invoke-Step 'remove detector' 30 "$root/podcastctl.exe" components remove --id vad | ConvertFrom-Json
  if (!$withoutVad.result.windowsSpeech.installed -or $withoutVad.result.windowsSpeech.vadReady -or
      !($withoutVad.result.models | Where-Object id -eq 'punctuate').installed) { throw 'Detector removal affected existing models' }
  $legacy = Invoke-Step 'legacy profile' 30 "$root/podcastctl.exe" components profiles | ConvertFrom-Json
  if (!$legacy.result.nativeReady -or $legacy.result.vadReady) { throw 'Legacy profile not usable' }
  $restored = Invoke-Step 'install detector' 90 "$root/podcastctl.exe" components install --id vad | ConvertFrom-Json
  if (!$restored.result.windowsSpeech.vadReady) { throw 'Detector reinstall failed' }
  $verified = Invoke-Step 'verify punctuation' 60 "$root/podcastctl.exe" components repair --id punctuate | ConvertFrom-Json
  if (!$verified.result.windowsSpeech.vadReady -or !($verified.result.models | Where-Object id -eq 'punctuate').installed) {
    throw 'Single model repair affected another model'
  }
  foreach ($pass in 1,2) {
    $connected = Invoke-Step "agent install $pass" 60 "$root/podcastctl.exe" agent install | ConvertFrom-Json
    if (!$connected.result.compatible -or !(Test-Path $agent)) { throw "Agent install $pass failed: $($connected.error.code)" }
    if ($connected.result.channel -ne 'release' -or $connected.result.skill.state -ne 'current' -or
        $connected.result.cli.state -ne 'current' -or $connected.result.media -ne 'current' -or
        $connected.result.speechWorker -ne 'current' -or $connected.result.needsSync) {
      throw 'Unexpected release integration status'
    }
    if (!(Test-Path (Join-Path $isolated '.agents/skills/podcast-edit/SKILL.md')) -or
        (Test-Path (Join-Path $isolated '.local/share/podcast-desktop/agent-dev'))) {
      throw 'Release installed outside its channel'
    }
  }
  if ($env:HATECUT_WINDOWS_UPDATES -eq '1') {
    $manifest = Join-Path (Split-Path $agent) 'installation.json'
    $record = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
    $record.version = '0.0.1'
    [IO.File]::WriteAllText($manifest, ($record | ConvertTo-Json -Depth 20 -Compress), [Text.UTF8Encoding]::new($false))
    $sync = Invoke-Step 'managed upgrade' 60 "$root/podcastctl.exe" agent sync | ConvertFrom-Json
    if (!$sync.ok -or (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).version -ne $version) {
      throw 'Managed release did not synchronize'
    }
  }
  $dll = "$root/PodcastSpeech/onnxruntime.dll"
  Move-Item $dll "$dll.saved"
  try {
    $broken = Invoke-Step 'missing DLL' 30 $agent agent status | ConvertFrom-Json
    if ($broken.result.compatible) { throw 'Missing DLL reported as compatible' }
    if ($broken.result.speechWorker -ne 'mismatch' -or !$broken.result.needsSync -or
        $broken.result.cli.state -ne 'current') { throw 'Missing DLL was not localized to speech' }
  } finally { Move-Item "$dll.saved" $dll }
  $healthy = Invoke-Step 'restored DLL' 30 $agent agent status | ConvertFrom-Json
  if (!$healthy.result.connected) { throw 'Agent did not recover' }
  Invoke-Step 'managed transcription' 180 $python -X utf8 "$PSScriptRoot/test_windows_asr.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac" --managed "$root/PodcastMedia/ffmpeg.exe" $agent
  $report = Join-Path $env:RUNNER_TEMP 'windows-performance.json'
  if ($Performance) {
    Invoke-Step 'manual benchmark' 1800 $python -X utf8 "$PSScriptRoot/benchmark-windows-speech.py" "$root/podcastctl.exe" "$root/intro-demo/recording.flac" "$root/PodcastMedia/ffmpeg.exe" $report
  }
  $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
  $demo = "$root\intro-demo\recording.flac"
  Invoke-Step 'CLI help' 15 "$root\podcastctl.exe" --help
  Invoke-Step 'media probe' 20 "$root\podcastctl.exe" media probe --input $demo
  Invoke-Step 'decode sample' 15 "$root\PodcastMedia\ffmpeg.exe" -nostdin -n -v error -i $demo -t 1 -f wav "$root\decode.wav"
  if ((Get-Item "$root\decode.wav").Length -le 80) { throw 'Decode failed' }
  Remove-Item "$root\decode.wav"
  $clip = Join-Path $isolated '交接样本.wav'
  Invoke-Step 'prepare handoff sample' 15 "$root\PodcastMedia\ffmpeg.exe" -nostdin -n -v error -i $demo -t 9 -ar 16000 -ac 1 $clip
  $pending = Invoke-Step 'queue project' 45 "$root/podcastctl.exe" project from-audio --input $clip --output $isolated --name '后台交接' | ConvertFrom-Json
  if ($pending.result.state -ne 'queued') { throw 'Expected a queued background project' }
  $pref = Join-Path (Split-Path $agent) 'codex-foreground.json'
  [IO.File]::WriteAllText($pref, '{"enabled":true}')
  $marker = Join-Path $speechDir 'win-speech.active'
  $active = Get-Content -LiteralPath $marker -Raw
  if ($active -notmatch '^win-speech-[a-zA-Z0-9-]+$') { throw 'Invalid active generation' }
  $snapshot = @{}
  foreach ($path in $pref, $agent, $pending.result.path, $clip, $marker) {
    $snapshot[$path] = (Get-FileHash -LiteralPath $path).Hash
  }
  foreach ($file in 'tokens.txt','model.int8.onnx','align.onnx','punc.onnx','vad.onnx') {
    $path = Join-Path "$speechDir/$active" $file
    $snapshot[$path] = (Get-FileHash -LiteralPath $path).Hash
  }
  # Use the same shell folders as the original NSIS installation.
  $saved = $env:PATH, $env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA
  try {
    $env:PATH, $env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA = $originalPath, $originalProfile, $originalLocal, $originalRoaming
    Invoke-Step 'install' 90 $Installer '/S' '/UPDATE' "/D=$root"
    Assert-Upgrade $root $version $snapshot
    $installedHash = (Get-FileHash "$root/podcastctl.exe").Hash
    Write-Host 'Checking same-version reinstall'
    # Simulate a missing runtime only inside this disposable test installation.
    $runtimeHash = (Get-FileHash -LiteralPath $dll).Hash
    Remove-Item -LiteralPath $dll
    Invoke-Step 'install' 90 $Installer '/S' "/D=$root"
    if ((Get-FileHash -LiteralPath $dll).Hash -ne $runtimeHash) { throw 'Reinstall did not restore ONNX runtime' }
    if ((Get-FileHash "$root/podcastctl.exe").Hash -ne $installedHash) { throw 'Reinstall changed CLI' }
    Assert-Upgrade $root $version $snapshot
  } finally {
    $env:PATH, $env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA = $saved
  }
  Assert-InstalledWindowsBundle $root $version
  $after = Invoke-Step 'agent after upgrade' 30 $agent agent status | ConvertFrom-Json
  if (!$after.result.connected -or !(Invoke-SpeechComponent list).installed) { throw 'Upgrade broke agent or models' }
  $inbox = Join-Path (Split-Path $agent) 'speech-handoffs'
  if ((Test-Path -LiteralPath $inbox) -and @(Get-ChildItem -LiteralPath $inbox -Filter 'speech-*.hatecut-speech-request').Count) {
    throw 'Unclaimed request before cold launch'
  }
  $claimError = Join-Path $inbox 'claim-error.txt'
  $env:HATECUT_TEST_HANDOFF = '1'
  $startup = [Diagnostics.Stopwatch]::StartNew()
  $cold = Invoke-Step 'cold launch' 45 $agent project from-audio --input $demo --output $isolated --name '冷启动' --no-speech | ConvertFrom-Json
  $env:HATECUT_TEST_HANDOFF = $null
  if ($cold.result.desktop.delivery -ne 'sent') { throw "Cold launch failed: $($cold | ConvertTo-Json -Compress)" }
  Write-Host 'BEGIN [desktop ready] limit=45s'
  $ready = $false
  $wait = [Diagnostics.Stopwatch]::StartNew()
  while ($wait.Elapsed.TotalSeconds -lt 45) {
    Start-Sleep -Seconds 1
    if (!$desktop) { $desktop = Get-TestDesktop | Select-Object -First 1 }
    if (!$desktop) { Write-Host 'Waiting for installed desktop PID'; continue }
    $desktop.Refresh()
    if ($desktop.HasExited) { throw 'Desktop exited early' }
    $pendingFiles = @(Get-ChildItem $inbox -Filter 'speech-*.hatecut-speech-request')
    $responding = $desktop.Responding
    $age = if ($pendingFiles.Count) { [math]::Round(([datetime]::UtcNow - $pendingFiles[0].LastWriteTimeUtc).TotalMilliseconds) } else { 0 }
    Write-Host "Desktop pid=$($desktop.Id) window=$($desktop.MainWindowHandle) responding=$responding pending=$($pendingFiles.Count) ageMs=$age"
    if (Test-Path -LiteralPath $claimError) {
      throw "Desktop claim failed: $(Get-Content -LiteralPath $claimError -Raw)"
    }
    if ($desktop.MainWindowHandle -ne 0 -and !$pendingFiles.Count -and $responding) {
      $ready = $true
      break
    }
  }
  if (!$ready) { throw 'Desktop did not show a responsive window and claim the request within 45s' }
  Write-Host 'OK [desktop ready]'
  $startup.Stop()
  $hot = Invoke-Step 'hot delivery' 45 $agent project from-audio --input $demo --output $isolated --name '运行中' --no-speech | ConvertFrom-Json
  if ($hot.result.desktop.delivery -ne 'received') { throw "Hot delivery failed: $($hot | ConvertTo-Json -Compress)" }
  $instances = @(Get-TestDesktop)
  if ($instances.Count -ne 1 -or $instances[0].Id -ne $desktop.Id -or $desktop.HasExited) {
    throw 'Hot delivery did not reuse the original desktop process'
  }
  $handoff = Invoke-Step 'speech handoff' 30 $agent --project $pending.result.path speech handoff --project-id $pending.result.projectId | ConvertFrom-Json
  if (!$handoff.ok) { throw 'Speech handoff failed' }
  $wait.Restart()
  $finished = $false
  while ($wait.Elapsed.TotalSeconds -lt 90) {
    if ($desktop.HasExited) { throw 'Desktop exited during speech handoff' }
    Start-Sleep -Seconds 1
    $reply = Invoke-Step 'speech status' 10 "$root/podcastctl.exe" --project $pending.result.path speech status | ConvertFrom-Json
    if (!$reply.ok) { throw 'Unable to read background speech state' }
    $track = $reply.result[0]
    Write-Host "Speech transcript=$($track.transcription.done) alignment=$($track.alignment.done) punctuation=$($track.punctuation.done)"
    if ($track.failed) { throw 'Background transcription failed' }
    if ($track.transcription.done -and $track.alignment.done -and $track.punctuation.done) { $finished = $true; break }
  }
  if (!$finished) { throw 'Desktop did not finish speech handoff' }
  if ($Performance) {
    $metrics = Get-Content -Raw $report | ConvertFrom-Json -AsHashtable
    $metrics.desktop = Measure-DesktopIdle $desktop 5
    $metrics.desktop.startupMs = $startup.ElapsedMilliseconds
    Start-Sleep -Seconds 55
    $metrics.desktop.steady = Measure-DesktopIdle $desktop 15
    $metrics | ConvertTo-Json -Depth 9 | Set-Content $report -Encoding utf8
  }
  Write-Host 'BEGIN [desktop close] limit=10s'
  $null = $desktop.CloseMainWindow()
  if (!$desktop.WaitForExit(10000)) { throw 'Desktop did not close normally' }
  Write-Host 'OK [desktop close]'
  if ((Invoke-SpeechComponent remove).installed -or (Invoke-SpeechComponent list).installed) {
    throw 'Managed model removal failed'
  }
  $preservedFiles = @{}
  foreach ($preserved in $pending.result.path, $unknown, $agent, $pref, $clip) {
    $preservedFiles[$preserved] = (Get-FileHash -LiteralPath $preserved).Hash
  }
} catch {
  $failure = $_
  Write-Warning "First failure at line $($_.InvocationInfo.ScriptLineNumber): $($_.Exception.Message)"
} finally {
  $env:PATH = $originalPath
  $env:USERPROFILE = $originalProfile
  $env:LOCALAPPDATA = $originalLocal
  $env:APPDATA = $originalRoaming
  try {
    # The launcher might fail before returning a receipt or a process handle.
    foreach ($app in (Get-TestDesktop)) {
      Write-Warning "Cleaning up desktop pid=$($app.Id) window=$($app.MainWindowHandle)"
      $app.Kill($true)
      if (!$app.WaitForExit(5000)) { throw 'Desktop cleanup timed out' }
    }
    $helpers = @(Get-Process -Name 'ffmpeg','ffprobe','podcast-speech','podcastctl' -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -and ($_.Path.Replace('\\?\','').StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase) -or $_.Path -eq $agent) })
    foreach ($helper in $helpers) {
      Write-Warning "Leftover $($helper.ProcessName) pid=$($helper.Id)"
      $helper.Kill($true)
      if (!$helper.WaitForExit(3000)) { throw 'Helper cleanup timed out' }
    }
    Invoke-Step 'uninstall' 45 "$root\uninstall.exe" '/S' "_?=$root"
  } catch {
    if (!$failure) { throw }
    Write-Warning "Cleanup failed: $($_.Exception.Message)"
  }
}
if ($failure) { throw $failure }
foreach ($preserved in $preservedFiles.Keys) {
  if ((Get-FileHash -LiteralPath $preserved).Hash -ne $preservedFiles[$preserved]) {
    throw "Uninstall changed user file: $preserved"
  }
}
if ($helpers.Count) { throw "Installed helpers still running after exit: $($helpers.ProcessName)" }
foreach ($file in 'podcast-desktop.exe','podcastctl.exe','PodcastMedia\ffmpeg.exe','PodcastMedia\ffprobe.exe','PodcastSpeech\podcast-speech.exe','PodcastSpeech\onnxruntime.dll') {
  if (Test-Path "$root\$file") { throw "Uninstall left $file" }
}
