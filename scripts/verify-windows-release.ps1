# Offline final gate only. No signing, installation, upload or app channel change.
param(
  [Parameter(Mandatory)][string]$Installer,
  [Parameter(Mandatory)][string]$PreviousVersion,
  [string]$PublisherSha256,
  [Parameter(Mandatory)][string]$PublicKey
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/windows-release.ps1"
$package = (Get-Item -LiteralPath $Installer).FullName
$key = (Get-Item -LiteralPath $PublicKey).FullName
if ($PSBoundParameters.ContainsKey("PublisherSha256")) { Assert-WindowsPublisher $package $PublisherSha256 }
Push-Location "$PSScriptRoot/.."
try {
  node scripts/release-windows.mjs verify $package '-' $PreviousVersion $key
  if ($LASTEXITCODE) { throw 'Windows updater verification failed' }
} finally { Pop-Location }
