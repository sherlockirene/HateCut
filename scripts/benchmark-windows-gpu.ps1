# Windows PowerShell 5.1. Keep the UTF-8 BOM when distributing.
$ErrorActionPreference = 'Stop'

function Get-Median($Numbers) {
  $sorted = @($Numbers | Sort-Object)
  $n = $sorted.Count
  if (!$n) { return $null }
  return ($sorted[[math]::Floor(($n-1)/2)] + $sorted[[math]::Floor($n/2)]) / 2.0
}

function Get-Backend($Asr, $Align) {
  if ($Asr -eq 'CPU' -and $Align -eq 'CPU') { return 'CPU' }
  if ($Asr -eq 'CPU 回退' -and $Align -eq 'CPU 回退') { return 'Fallback' }
  if ($Asr -like 'DirectML · ?*' -and $Align -like 'DirectML · ?*') { return 'GPU' }
  if (($Asr -like 'DirectML · ?*' -and $Align -eq 'CPU 回退') -or
      ($Align -like 'DirectML · ?*' -and $Asr -eq 'CPU 回退')) { return 'Mixed' }
  return 'Unknown'
}

function Find-HateCut {
  $keys = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
            'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')
  $locations = @(Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'HateCut*' } | ForEach-Object {
      if ($_.InstallLocation) { $_.InstallLocation.Trim('"') }
      if ($_.UninstallString -match '^"?(.+)\\uninstall\.exe') { $Matches[1] }
    })
  foreach ($root in ($locations + @("$env:LOCALAPPDATA\HateCut","$env:ProgramFiles\HateCut"))) {
    if ((Test-Path -LiteralPath "$root/PodcastSpeech/directml/podcast-speech.exe") -and
        (Test-Path -LiteralPath "$root/podcastctl.exe")) { return "$root/podcastctl.exe" }
  }
  throw '未找到 GPU 测试版。请先安装带 DirectML 的 Windows 版本。'
}

# Same JSON protocol and pipe draining as windows-step.ps1, including on PowerShell 5.1.
function Invoke-BenchCli([string]$Label, [int]$Seconds, [string[]]$Options) {
  $info = [Diagnostics.ProcessStartInfo]::new($cli)
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $info.RedirectStandardError = $true
  $info.StandardOutputEncoding = $info.StandardErrorEncoding = [Text.Encoding]::UTF8
  $info.WorkingDirectory = $temp
  $info.Arguments = ($Options | ForEach-Object {
    if ($_ -match '"') { throw '参数中包含无效的双引号。' }
    '"' + ($_ -replace '(\\+)$','$1$1') + '"'
  }) -join ' '
  foreach ($key in $profileEnv.Keys) { $info.EnvironmentVariables[$key] = $profileEnv[$key] }
  $info.EnvironmentVariables.Remove('PODCAST_SPEECH_CONFIG')
  $info.EnvironmentVariables['HATECUT_BENCH_THREADS'] = '0'
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $child = [Diagnostics.Process]::Start($info)
  try {
    $stdout = $child.StandardOutput.ReadToEndAsync()
    $stderr = $child.StandardError.ReadToEndAsync()
    while (!$child.WaitForExit(500)) {
      if ($clock.Elapsed.TotalSeconds -ge $Seconds) { throw "$Label 超时。请尝试较短的音频。" }
      if ($Seconds -gt 60) { Write-Progress -Activity $Label -Status "已用 $([int]$clock.Elapsed.TotalSeconds) 秒" }
    }
    $clock.Stop()
    if (![Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout,$stderr), 5000)) { throw "$Label 输出超时" }
    $script:lastMs = $clock.ElapsedMilliseconds
    $script:trace = $stderr.Result
    $reply = $stdout.Result | ConvertFrom-Json
    if ($child.ExitCode -ne 0 -or !$reply.ok) { throw "$Label 失败。$($reply.error.code) $($reply.error.message)" }
    return $reply.result
  } finally {
    Write-Progress -Activity $Label -Completed
    if (!$child.HasExited) { & "$env:SystemRoot/System32/taskkill.exe" /PID $child.Id /T /F | Out-Null }
    $child.Dispose()
  }
}

function Get-Store {
  $inventory = Invoke-BenchCli '检查数据目录' 60 @('storage','inspect')
  $item = @($inventory.items | Where-Object id -eq 'components')
  if ($item.Count -ne 1 -or !$item[0].paths[0]) { throw '无法确认组件目录。' }
  return (Join-Path $item[0].paths[0] 'windows-speech')
}

function Get-LoadTime($Log, $Lane) {
  $events = [regex]::Matches($Log, "HC_MODEL $Lane [0-9]+ ([0-9]+)")
  if ($events.Count) { return [int]$events[$events.Count-1].Groups[1].Value }
}

function Measure-Round($Number, $Mode) {
  $label = "第 $Number/6 轮 · $Mode"
  Write-Host "$label 正在准备独立项目…"
  $id = if ($Mode -eq 'CPU') { 'onnx-cpu' } else { 'directml' }
  $selected = Invoke-BenchCli '切换推理设备' 60 @('components','select','--id',$id)
  if ($selected.windowsSpeech.inference.device -ne $id) { throw '设备切换未生效。' }
  $folder = Join-Path $temp "round-$Number"
  [void][IO.Directory]::CreateDirectory($folder)
  try {
    $project = Invoke-BenchCli '导入录音' 600 @('project','from-audio','--input',$audio,'--output',$folder,'--name',"Bench-$Number")
    $importMs = $script:lastMs
    if ($project.state -ne 'queued' -or !$project.path) { throw '临时项目未进入转写队列。请先关闭 HateCut 再试。' }
    $prefix = @('--project',$project.path)
    $status = @(Invoke-BenchCli $label $timeout ($prefix + @('speech','run')))
    $ms = $script:lastMs
    $log = $script:trace
    $job = $status[0]
    if ($status.Count -ne 1 -or $job.failed -or $job.running -or $job.queued -or
        !$job.transcription.done -or !$job.alignment.done -or !$job.punctuation.done -or $ms -le 0) {
      throw '转写、对齐或标点未完成。请选择含清晰人声的音频。'
    }
    $catalog = Invoke-BenchCli '核对执行设备' 60 @('components','list')
    $receipt = $catalog.windowsSpeech.inference
    $backend = Get-Backend $receipt.transcribe $receipt.align
    $doc = Invoke-BenchCli '核对转写结果' 180 ($prefix + @('timeline','document'))
    $text = $doc.words.text -join ''
    if (!$text.Trim()) { throw '未识别出有效文字。' }
    if ($Number -eq 1) { $script:reference = $text }
    Write-Host "$label 完成，耗时 $([math]::Round($ms/1000,2)) 秒。转写 $($receipt.transcribe)，对齐 $($receipt.align)"
    [pscustomobject][ordered]@{
      round=$Number; requested=$Mode; actual=$backend; transcribe=$receipt.transcribe; align=$receipt.align
      importMs=$importMs; wallMs=$ms; realtime=[math]::Round($duration*1000/$ms,2)
      rtf=[math]::Round($ms/1000/$duration,5); characters=$text.Length; sameText=($text -ceq $script:reference)
      asrLoadMs=(Get-LoadTime $log 'transcribe'); alignLoadMs=(Get-LoadTime $log 'align')
      pcmLaunches=([regex]::Matches($log,'HC_MEDIA pcm_(pipe|file)\b')).Count
    }
  } finally { Remove-Item -LiteralPath $folder -Recurse -Force }
}

function Save-Report($Rows, $Folder, $Duration, $Hardware) {
  $cpu = @($Rows | Where-Object { $_.requested -eq 'CPU' -and $_.actual -eq 'CPU' })
  $gpu = @($Rows | Where-Object { $_.requested -eq 'GPU' -and $_.actual -eq 'GPU' })
  $c = Get-Median @($cpu | ForEach-Object wallMs)
  $g = Get-Median @($gpu | ForEach-Object wallMs)
  $ratio = $null
  $summary = "有效轮次 CPU $($cpu.Count)/3，GPU $($gpu.Count)/3。未完成全部双阶段 DirectML 测试，暂不计算加速比。"
  if ($cpu.Count -eq 3 -and $gpu.Count -eq 3) {
    $ratio = [math]::Round($c/$g,3)
    $summary = "GPU 相对 CPU 为 $ratio 倍 · 用时变化 $([math]::Round(($g/$c-1)*100,1))%"
  }
  $report = [ordered]@{ audioSeconds=$Duration; hardware=$Hardware; cpuMedianMs=$c; gpuMedianMs=$g; speedup=$ratio; rounds=$Rows }
  $report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath "$Folder/results.json" -Encoding UTF8
  $Rows | Export-Csv -LiteralPath "$Folder/results.csv" -NoTypeInformation -Encoding UTF8
  $body = foreach ($r in $Rows) {
    $a = [Net.WebUtility]::HtmlEncode($r.transcribe)
    $b = [Net.WebUtility]::HtmlEncode($r.align)
    $match = if ($r.sameText) { '一致' } else { '有差异' }
    "<tr><td>$($r.round) · $($r.requested)</td><td>$a</td><td>$b</td><td>$($r.wallMs/1000) s</td><td>$($r.realtime)×</td><td>$match</td></tr>"
  }
  $hardwareText = [Net.WebUtility]::HtmlEncode($Hardware)
  @"
<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>HateCut 本机推理对比</title><style>
body{font:16px/1.65 "Segoe UI",sans-serif;background:#f4f6fa;color:#192940;margin:5% auto;padding:0 4%;max-width:1100px}
h1{font-size:26px}header{background:#143253;color:white;padding:22px;border-radius:14px}
table{width:100%;border-collapse:collapse;background:white}td,th{text-align:left;padding:12px;border-bottom:1px solid #dae1ea}
th,p{color:#526277}section{overflow:auto}strong{font-size:21px}
</style><h1>HateCut · Windows 本机推理对比</h1><p>音频 $Duration 秒 · $hardwareText</p>
<header><strong>$summary</strong><br>有效轮次中位数　CPU $(if ($c) { "$($c/1000) 秒" } else { '—' })　GPU $(if ($g) { "$($g/1000) 秒" } else { '—' })</header>
<h2>逐轮结果</h2><section><table><tr><th>轮次 · 选择</th><th>转写</th><th>对齐</th><th>总用时</th><th>实时倍速</th><th>与首轮文本</th></tr>
$($body -join '')
</table></section><p>总用时从启动语音队列到处理完成，包含模型加载、解码、识别、标点、对齐与重试，不含项目导入。实时倍速越大越快。加速比大于 1 表示 GPU 更快。若文本有差异，请复核识别质量。</p>
<p>仅转写与对齐均报告 DirectML 的轮次计入 GPU。部分算子仍可能使用 CPU。CSV 和 JSON 另含导入、模型加载毫秒数、解码启动次数与实时因子。</p></html>
"@ | Set-Content -LiteralPath "$Folder/report.html" -Encoding UTF8
}

function Start-Comparison($cli, $audio, $destination, $hardware) {
  $temp = Join-Path ([IO.Path]::GetTempPath()) ("HateCut-bench-" + [guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($temp)
  $profileEnv = @{}
  try {
    $installed = Get-Store
    $marker = Join-Path $installed 'win-speech.active'
    if (!(Test-Path -LiteralPath $marker)) { throw '请先在「模型与组件」中安装全部语音模型。' }
    $leaf = [IO.File]::ReadAllText($marker).Trim()
    if ($leaf -notmatch '^win-speech-[a-zA-Z0-9-]+$') { throw '语音模型目录无效，请先校验并修复。' }
    $source = Join-Path $installed $leaf
    $profileEnv = @{ USERPROFILE=$temp; LOCALAPPDATA="$temp/AppData/Local"; APPDATA="$temp/AppData/Roaming"; XDG_CONFIG_HOME=$temp }
    foreach ($dir in $profileEnv.Values) { [void][IO.Directory]::CreateDirectory($dir) }
    $store = Get-Store
    $allowed = [IO.Path]::GetFullPath($temp) + [IO.Path]::DirectorySeparatorChar
    $actual = [IO.Path]::GetFullPath(($store -replace '^\\\\\?\\',''))
    if (!$actual.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase)) { throw '无法隔离测试目录，已停止，未切换设备。' }
    Write-Host '正在离线校验本机模型。测试期间请勿启动 HateCut，保持电脑接通电源。'
    $ready = Invoke-BenchCli '准备模型，请确认已安装全部模型' 300 @('components','setup','--input',$source)
    if (!$ready.windowsSpeech.installed -or !$ready.windowsSpeech.inference.device) { throw '请安装支持推理设备切换的 GPU 测试版。' }
    $media = Invoke-BenchCli '读取音频' 120 @('media','probe','--input',$audio)
    $duration = [math]::Round($media.durationUs/1000000.0,3)
    if ($duration -le 0) { throw '无法确定录音时长。' }
    $timeout = [int][math]::Min(2000000,300 + 3*$duration)
    $rows = @()
    $order = @('CPU','GPU','GPU','CPU','CPU','GPU')
    [void][IO.Directory]::CreateDirectory($destination)
    Write-Host "音频 $duration 秒，共 6 轮。报告目录 $destination"
    foreach ($mode in $order) {
      foreach ($lane in 'transcribe','align') {
        $old = Join-Path $store "last-$lane"
        if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force }
      }
      $rows += Measure-Round ($rows.Count+1) $mode
      Save-Report $rows $destination $duration $hardware
    }
  } finally {
    $script:reference = $null
    $script:trace = $null
    Remove-Item -LiteralPath $temp -Recurse -Force
  }
}

if ($MyInvocation.InvocationName -ne '.') {
  Add-Type -AssemblyName System.Windows.Forms
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title = '选择一段有清晰人声的音频，建议 5 至 15 分钟'
  $dialog.Filter = '音频文件|*.wav;*.mp3;*.flac;*.aac;*.m4a;*.ogg;*.opus;*.wma;*.aiff;*.mp4;*.mkv;*.webm|所有文件|*.*'
  try {
    if ($dialog.ShowDialog() -ne 'OK') { return }
    $audioFile = $dialog.FileName
  } finally { $dialog.Dispose() }
  $desktop = [Environment]::GetFolderPath('DesktopDirectory')
  $reportDir = Join-Path $desktop ("HateCut-Benchmark-" + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
  $hardware = '硬件信息不可用'
  try {
    $cpuName = (Get-CimInstance Win32_Processor -ErrorAction Stop).Name -join ', '
    $gpuName = (Get-CimInstance Win32_VideoController -ErrorAction Stop).Name -join ', '
    $hardware = "$cpuName / $gpuName"
  } catch { Write-Warning '未读取到硬件名称，继续测试。' }
  Start-Comparison (Find-HateCut) $audioFile $reportDir $hardware
  Write-Host "测试完成。$reportDir"
  Invoke-Item -LiteralPath "$reportDir/report.html"
}
