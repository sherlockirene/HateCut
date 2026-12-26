function Assert-WindowsPublisher([string]$Path, [string]$Publisher) {
  if ($Publisher -notmatch '^[a-fA-F0-9]{64}$') { throw 'Trusted signer certificate SHA256 required' }
  $proof = Get-AuthenticodeSignature -LiteralPath $Path
  if ($proof.Status -ne 'Valid' -or !$proof.SignerCertificate -or !$proof.TimeStamperCertificate) {
    throw "Missing valid timestamped Authenticode signature: $Path"
  }
  if ($proof.SignerCertificate.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -ne $Publisher) {
    throw "Unexpected Authenticode publisher: $Path"
  }
}

function Assert-InstalledWindowsBundle([string]$Root, [string]$Version) {
  $versionText = Invoke-Step 'packaged CLI version' 15 "$Root/podcastctl.exe" --version
  if ($versionText.Trim() -ne "podcastctl $Version") { throw "CLI version mismatch: $versionText" }
  foreach ($relative in 'podcast-desktop.exe','podcastctl.exe','PodcastSpeech/podcast-speech.exe',
    'PodcastSpeech/directml/podcast-speech.exe','PodcastSpeech/directml/onnxruntime.dll',
    'PodcastSpeech/directml/DirectML.dll','PodcastSpeech/directml/sherpa-onnx-c-api.dll',
    'PodcastSpeech/sherpa-onnx-c-api.dll','PodcastSpeech/onnxruntime.dll','PodcastSpeech/onnxruntime_providers_shared.dll',
    'PodcastMedia/ffmpeg.exe','PodcastMedia/ffprobe.exe') {
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead((Join-Path $Root $relative)))
    try {
      if ($reader.ReadUInt16() -ne 0x5a4d) { throw "Not a Windows image: $relative" }
      $reader.BaseStream.Position = 60
      $reader.BaseStream.Position = $reader.ReadUInt32()
      if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) { throw "Expected x64 PE: $relative" }
    } finally { $reader.Dispose() }
  }
  foreach ($relative in 'PodcastMedia/COPYING.LGPLv2.1','PodcastMedia/LICENSE.md','PodcastMedia/build-media-windows.sh',
    'PodcastSpeech/directml/LICENSE.txt','PodcastSpeech/directml/DirectML-ThirdPartyNotices.txt',
    'PodcastSpeech/directml/LICENSE','PodcastSpeech/directml/ThirdPartyNotices.txt',
    'PodcastSpeech/json-LICENSE','PodcastSpeech/sherpa-LICENSE','PodcastSpeech/ort-LICENSE',
    'PodcastSpeech/ort-ThirdPartyNotices.txt','PodcastSpeech/silero-vad-LICENSE','PodcastSpeech/faster-whisper-LICENSE',
    'intro-demo/NOTICE.md') {
    if ((Get-Item -LiteralPath (Join-Path $Root $relative) -ErrorAction Stop).Length -le 0) {
      throw "Missing third-party notice: $relative"
    }
  }
  Write-Host "Verified Windows x64 binaries, version $Version and installed notices"
}
