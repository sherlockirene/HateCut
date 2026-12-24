param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP "HateCut test $PID"
if (Test-Path $root) { throw 'Expected a clean install directory' }
function Invoke-Setup([string]$File, [string[]]$Options) {
  $process = Start-Process -FilePath $File -ArgumentList $Options -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "$File exited with $($process.ExitCode)" }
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
  $desktop = Start-Process -FilePath "$root\podcast-desktop.exe" -PassThru
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 1
    $desktop.Refresh()
    if ($desktop.HasExited) { throw 'Desktop exited early' }
    if ($desktop.MainWindowHandle -ne 0 -and $desktop.Responding) { break }
  }
  if ($i -eq 60) { throw 'Installed desktop did not respond' }
} finally {
  $env:PATH = $originalPath
  if ($desktop -and !$desktop.HasExited) {
    $null = $desktop.CloseMainWindow()
    if (!$desktop.WaitForExit(5000)) { $desktop.Kill($true); $desktop.WaitForExit() }
  }
  Invoke-Setup "$root\uninstall.exe" @('/S', "_?=$root")
}
foreach ($file in 'podcast-desktop.exe','podcastctl.exe','PodcastMedia\ffmpeg.exe','PodcastMedia\ffprobe.exe','PodcastSpeech\podcast-speech.exe','PodcastSpeech\onnxruntime.dll') {
  if (Test-Path "$root\$file") { throw "Uninstall left $file" }
}
