# This fixture changes NSIS version metadata only. Do not publish its installer.
function Assert-InstallerVersion([string]$Root, [string]$Expected) {
  $keys = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
            'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')
  $matchesForRoot = @(Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'HateCut*' -and
      ($_.InstallLocation -like "*$Root*" -or $_.UninstallString -like "*$Root*") })
  if (!$matchesForRoot.Count -or @($matchesForRoot | Where-Object DisplayVersion -ne $Expected).Count) {
    throw "Uninstall registration does not show $Expected for $Root"
  }
  Write-Host "Verified installed NSIS version $Expected"
}

function Install-UpgradeFixture([string]$Package, [string]$Root) {
  Invoke-Step 'install' 90 $Package '/S' "/D=$Root"
  Assert-InstallerVersion $Root '0.1.31'
}

function Assert-Upgrade([string]$Root, [string]$Version, [hashtable]$Snapshot) {
  Assert-InstallerVersion $Root $Version
  foreach ($file in $Snapshot.Keys) {
    if ((Get-FileHash -LiteralPath $file).Hash -ne $Snapshot[$file]) {
      throw "Upgrade changed user file: $file"
    }
  }
  Write-Host "Verified $($Snapshot.Count) preserved project, preference, agent and model files"
}
