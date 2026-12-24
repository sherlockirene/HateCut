# Pipeline output is reserved for the caller's JSON. Always bound both process
# exit and pipe EOF: a launcher can exit while a descendant holds a pipe.
function Invoke-Step {
  # No named parameters: PowerShell would consume the child's -File or
  # abbreviated switches before we can forward them.
  $Label, $Seconds, $File, $options = $args
  if (!$File -or [int]$Seconds -le 0) { throw "Invalid step: $Label" }
  $info = [Diagnostics.ProcessStartInfo]::new($File)
  $info.UseShellExecute = $false
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.StandardOutputEncoding = $info.StandardErrorEncoding = [Text.Encoding]::UTF8
  if ($Label -in 'install','uninstall') {
    # NSIS requires the last directory switch to be unquoted, including spaces.
    $info.Arguments = $options -join ' '
  } else {
    foreach ($value in $options) { $info.ArgumentList.Add([string]$value) }
  }
  $clock = [Diagnostics.Stopwatch]::StartNew()
  Write-Host "BEGIN [$Label] exe=$File limit=${Seconds}s"
  $child = [Diagnostics.Process]::Start($info)
  try {
    Write-Host "RUN [$Label] pid=$($child.Id)"
    $child.StandardInput.Close()
    $stdout = $child.StandardOutput.ReadToEndAsync()
    $stderr = $child.StandardError.ReadToEndAsync()
    if (!$child.WaitForExit($Seconds * 1000)) {
      throw "[$Label] process timeout after ${Seconds}s pid=$($child.Id)"
    }
    if (![Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout,$stderr), 3000)) {
      throw "[$Label] output timeout after process exit, possible inherited pipe"
    }
    if ($stderr.Result) { Write-Host $stderr.Result }
    if ($child.ExitCode -ne 0) {
      throw "[$Label] exit $($child.ExitCode): $($stdout.Result)"
    }
    Write-Host "OK [$Label] $($clock.ElapsedMilliseconds)ms"
    return $stdout.Result
  } finally {
    if (!$child.HasExited) {
      $child.Kill($true)
      if (!$child.WaitForExit(3000)) { Write-Warning "[$Label] process still alive" }
    }
    $child.Dispose()
  }
}
