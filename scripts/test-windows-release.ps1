$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/windows-release.ps1"
. "$PSScriptRoot/windows-upgrade.ps1"

function Assert-Rejected([scriptblock]$Test, [string]$Expected) {
  try { & $Test } catch {
    if ($_.Exception.Message -notlike "*$Expected*") { throw }
    return
  }
  throw "Expected rejection: $Expected"
}

# Exercise release gates without a certificate, network, private key or registry writes.
function Get-AuthenticodeSignature { param($LiteralPath) return $script:proof }
$pin = 'b' * 64
$certificate = [pscustomobject]@{}
$certificate | Add-Member ScriptMethod GetCertHashString { 'b' * 64 }
$script:proof = @{ Status = 'NotSigned'; SignerCertificate = $certificate; TimeStamperCertificate = $null }
Assert-Rejected { Assert-WindowsPublisher 'fixture' $pin } 'signature'
$script:proof.Status = 'Valid'
Assert-Rejected { Assert-WindowsPublisher 'fixture' $pin } 'signature'
$script:proof.TimeStamperCertificate = 'fixture'
Assert-Rejected { Assert-WindowsPublisher 'fixture' ('a' * 64) } 'publisher'
Assert-WindowsPublisher 'fixture' $pin

function Get-ItemProperty { param($Path, $ErrorAction) return $script:registration }
$script:registration = @{ DisplayName='HateCut'; DisplayVersion='0.1.31'; InstallLocation='C:\HateCut test' }
Assert-InstallerVersion 'C:\HateCut test' '0.1.31'
Assert-Rejected { Assert-InstallerVersion 'C:\HateCut test' '0.1.32' } 'registration'
Assert-Rejected { Assert-InstallerVersion 'C:\other' '0.1.31' } 'registration'
Write-Host 'OK [release rejection checks]'

# Use a private fixture directory and fabricated headers, never run these files.
function Invoke-Step { return 'podcastctl 0.1.32' }
$folder = [IO.Directory]::CreateTempSubdirectory('发布 校验 ')
try {
  $root = $folder.FullName
  $image = [byte[]]::new(70)
  $image[0] = 0x4d
  $image[1] = 0x5a
  $image[60] = 64
  $image[64] = 0x50
  $image[65] = 0x45
  $image[68] = 0x64
  $image[69] = 0x86
  foreach ($dir in 'PodcastMedia','PodcastSpeech','PodcastSpeech/directml','intro-demo') {
    [void][IO.Directory]::CreateDirectory((Join-Path $root $dir))
  }
  foreach ($name in 'podcast-desktop.exe','podcastctl.exe','PodcastSpeech/podcast-speech.exe',
    'PodcastSpeech/directml/podcast-speech.exe','PodcastSpeech/directml/onnxruntime.dll',
    'PodcastSpeech/directml/DirectML.dll','PodcastSpeech/directml/sherpa-onnx-c-api.dll',
    'PodcastSpeech/sherpa-onnx-c-api.dll','PodcastSpeech/onnxruntime.dll','PodcastSpeech/onnxruntime_providers_shared.dll',
    'PodcastMedia/ffmpeg.exe','PodcastMedia/ffprobe.exe') {
    [IO.File]::WriteAllBytes((Join-Path $root $name), $image)
  }
  foreach ($notice in 'PodcastMedia/COPYING.LGPLv2.1','PodcastMedia/LICENSE.md','PodcastMedia/build-media-windows.sh',
    'PodcastSpeech/directml/LICENSE.txt','PodcastSpeech/directml/DirectML-ThirdPartyNotices.txt',
    'PodcastSpeech/directml/LICENSE','PodcastSpeech/directml/ThirdPartyNotices.txt',
    'PodcastSpeech/json-LICENSE','PodcastSpeech/sherpa-LICENSE','PodcastSpeech/ort-LICENSE',
    'PodcastSpeech/ort-ThirdPartyNotices.txt','PodcastSpeech/silero-vad-LICENSE','PodcastSpeech/faster-whisper-LICENSE',
    'intro-demo/NOTICE.md') {
    [IO.File]::WriteAllText((Join-Path $root $notice), 'test')
  }
  Assert-InstalledWindowsBundle $root '0.1.32'
  Assert-Rejected { Assert-InstalledWindowsBundle $root '0.1.33' } 'CLI version'
  $demo = Join-Path $root 'intro-demo/NOTICE.md'
  $snapshot = @{}
  $snapshot[$demo] = (Get-FileHash -LiteralPath $demo).Hash
  [IO.File]::WriteAllText($demo, '')
  Assert-Rejected { Assert-Upgrade 'C:\HateCut test' '0.1.31' $snapshot } 'changed user file'
  Assert-Rejected { Assert-InstalledWindowsBundle $root '0.1.32' } 'third-party notice'
  $image[68] = 0x64
  $image[69] = 0xaa
  [IO.File]::WriteAllBytes((Join-Path $root 'podcastctl.exe'), $image)
  Assert-Rejected { Assert-InstalledWindowsBundle $root '0.1.32' } 'x64 PE'
} finally { $folder.Delete($true) }
Write-Host 'OK [Windows image and preservation checks]'
