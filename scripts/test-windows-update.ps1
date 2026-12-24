# Exercise the release verifier against a copy. Never publish a test signature.
param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
$dir = [IO.Directory]::CreateTempSubdirectory('HateCut update ')
try {
  $version = (Get-Content -Raw package.json | ConvertFrom-Json).version
  $candidate = Join-Path $dir.FullName "HateCut_${version}_x64-setup.exe"
  $key = Join-Path $dir.FullName 'fixture'
  Copy-Item -LiteralPath $Installer -Destination $candidate
  node node_modules/@tauri-apps/cli/tauri.js signer generate --ci -p fixture -w $key > $null
  if ($LASTEXITCODE) { throw 'Test key generation failed' }
  node node_modules/@tauri-apps/cli/tauri.js signer sign -p fixture -f $key --app-version $version $candidate > $null
  if ($LASTEXITCODE) { throw 'Fixture signing failed' }
  $params = @{ Installer = $candidate; PreviousVersion = '0.1.31'; PublicKey = "$key.pub" }
  & "$PSScriptRoot/verify-windows-release.ps1" @params
  [IO.File]::AppendAllText($candidate, 'tampered')
  try {
    & "$PSScriptRoot/verify-windows-release.ps1" @params 2>$null
  } catch {
    if ($_.Exception.Message -ne 'Windows updater verification failed') { throw }
    Write-Host 'OK [tampered installer rejected]'
    $global:LASTEXITCODE = 0
    return
  }
  throw 'Tampered installer passed verification'
} finally {
  $dir.Delete($true)
}
