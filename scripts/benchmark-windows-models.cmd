@echo off
setlocal DisableDelayedExpansion
set "HC_SELF=%~f0"
set "HC_SOURCE=%~f1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command "$ErrorActionPreference='Stop'; $s=[IO.File]::ReadAllText($env:HC_SELF); . ([scriptblock]::Create(($s -split '(?m)^:powershell\r?$',2)[1])); Start-ModelTest"
if errorlevel 1 pause
exit /b
:powershell
$ErrorActionPreference='Stop'
$upload = 'LOCAL_REPORT_ONLY'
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

function Split-Pcm($Raw,$Folder) {
  $stream=[IO.File]::OpenRead($Raw)
  try {
    $buffer=[byte[]]::new(480000)
    $i=0
    while (($n=$stream.Read($buffer,0,$buffer.Length)) -gt 0) {
      if ($n -lt 800) { break }
      $path=Join-Path $Folder ("part-{0:D5}.wav" -f (++$i))
      $w=[IO.BinaryWriter]::new([IO.File]::Create($path))
      try {
        $w.Write([Text.Encoding]::ASCII.GetBytes('RIFF'))
        $w.Write([int](36+$n))
        $w.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
        $w.Write([int]16)
        $w.Write([int16]1)
        $w.Write([int16]1)
        $w.Write([int]16000)
        $w.Write([int]32000)
        $w.Write([int16]2)
        $w.Write([int16]16)
        $w.Write([Text.Encoding]::ASCII.GetBytes('data'))
        $w.Write([int]$n)
        $w.Write($buffer,0,$n)
      } finally { $w.Dispose() }
      [pscustomobject]@{path=$path;ms=[math]::Floor($n/32);index=$i}
    }
  } finally { $stream.Dispose() }
}

function Get-Percentile($Values,$Fraction) {
  $sorted=@($Values | Sort-Object)
  if ($sorted.Count) { $sorted[[int][math]::Ceiling($sorted.Count*$Fraction)-1] }
}

function Invoke-Model($Exe,$Model,$Lane,$Device,$Parts,$Reference,$LogDir) {
  $info=[Diagnostics.ProcessStartInfo]::new($Exe)
  $info.UseShellExecute=$false
  $info.CreateNoWindow=$true
  $info.RedirectStandardInput=$info.RedirectStandardOutput=$info.RedirectStandardError=$true
  $info.StandardOutputEncoding=$info.StandardErrorEncoding=[Text.Encoding]::UTF8
  $info.EnvironmentVariables['HATECUT_BENCH_THREADS']='0'
  $info.EnvironmentVariables['HATECUT_DEVICE']='directml'
  $info.Arguments=$Lane+' "'+$Model+'"'
  $label="$Device-$Lane"
  $row=[ordered]@{device=$Device;lane=$Lane;ok=$false;adapter='';error='';samples=@();audioMs=0;totalMs=0;loadMs=$null;threads=$null}
  $proc=$null
  $errTask=$null
  $windows=@($Parts | Where-Object { $Lane -eq 'transcribe' -or $Reference[$_.index].units.Count -gt 0 })
  $index=0
  $lines=Join-Path $LogDir "$label.log"
  Write-Host "开始 $label · $($windows.Count) 段"
  try {
    if (!$windows.Count) { throw 'no-speech' }
    $clock=[Diagnostics.Stopwatch]::StartNew()
    $proc=[Diagnostics.Process]::Start($info)
    $errTask=$proc.StandardError.ReadToEndAsync()
    $inputPipe=$proc.StandardInput.BaseStream
    for ($j=-1; $j -lt $windows.Count; ++$j) {
      $part=$windows[[math]::Max(0,$j)]
      $index=$part.index
      $q=@{op=$Lane;audio=$part.path;ownedStartMs=0;ownedEndMs=[int]$part.ms}
      if ($Lane -eq 'align') { $q.units=$Reference[$index].units }
      $bytes=[Text.Encoding]::UTF8.GetBytes(($q | ConvertTo-Json -Depth 4 -Compress)+"`n")
      $sw=[Diagnostics.Stopwatch]::StartNew()
      $inputPipe.Write($bytes,0,$bytes.Length)
      $inputPipe.Flush()
      $read=$proc.StandardOutput.ReadLineAsync()
      if (!$read.Wait(180000)) { throw 'timeout' }
      $elapsed=[math]::Round($sw.Elapsed.TotalMilliseconds,2)
      if (!$read.Result) { throw 'worker-exit' }
      if ($j -eq -1) { $row.coldMs=$clock.ElapsedMilliseconds }
      $answer=$read.Result | ConvertFrom-Json
      if ($answer.error -or $null -eq $answer.items) { throw 'worker-error' }
      if ($Device -eq 'GPU') {
        if (!$answer.adapter -or ($row.adapter -and $row.adapter -ne $answer.adapter)) { throw 'adapter-missing' }
        $row.adapter=$answer.adapter
      }
      if ($j -eq -1) { continue }
      $items=@($answer.items)
      $text=($items | ForEach-Object { $_.text }) -join ''
      $sample=[ordered]@{segment=$index;audioMs=$part.ms;ms=$elapsed;characters=$text.Length;items=$items.Count}
      if ($Lane -eq 'transcribe') {
        if ($Device -eq 'CPU') {
          $chars=($text -replace '[\s\p{P}]','').ToCharArray()
          $Reference[$index]=@{text=$text;units=@($chars | ForEach-Object { [string]$_ })}
        } else { $sample.sameText=($text -ceq $Reference[$index].text) }
      } else {
        $sample.complete=($items.Count -eq $q.units.Count)
        if ($Device -eq 'CPU') { $Reference[$index].boundaries=$items }
        elseif ($sample.complete -and $Reference[$index].boundaries.Count -eq $items.Count) {
          $delta=0
          for ($k=0;$k -lt $items.Count;++$k) {
            $base=$Reference[$index].boundaries[$k]
            $delta+=[math]::Abs($items[$k].startMs-$base.startMs)+[math]::Abs($items[$k].endMs-$base.endMs)
          }
          $sample.meanBoundaryDeltaMs=[math]::Round($delta/(2*$items.Count),2)
        }
      }
      $row.samples+=([pscustomobject]$sample)
      $row.audioMs+=$part.ms
      $row.totalMs+=$elapsed
      $sample | ConvertTo-Json -Compress | Add-Content -LiteralPath $lines -Encoding UTF8
      Write-Host "$label  $($j+1)/$($windows.Count)  $elapsed ms"
    }
    $proc.StandardInput.Close()
    if (!$proc.WaitForExit(10000) -or $proc.ExitCode -ne 0) { throw 'worker-shutdown' }
    if ($Lane -eq 'transcribe' -and !($row.samples | Where-Object { $_.characters -gt 0 })) { throw 'no-speech' }
    if ($Lane -eq 'align' -and !($row.samples | Where-Object complete)) { throw 'empty-alignment' }
    $row.ok=$true
  } catch {
    $reason=$_.Exception.Message
    if ($reason -notmatch '^(timeout|worker-exit|worker-error|worker-shutdown|adapter-missing|no-speech|empty-alignment)$') { $reason='runtime-error' }
    $row.error="segment $index / $reason"
    Write-Warning "$label $($row.error)"
    $_.Exception.Message | Add-Content -LiteralPath $lines -Encoding UTF8
  } finally {
    if ($proc) {
      if (!$proc.HasExited) { $proc.Kill(); [void]$proc.WaitForExit(3000) }
      if ($proc.HasExited) { $row.exitCode=$proc.ExitCode }
      if ($errTask -and $errTask.Wait(3000)) {
        $errTask.Result | Add-Content -LiteralPath $lines -Encoding UTF8
        if ($errTask.Result -match "HC_MODEL $Lane (\d+) (\d+)") {
          $row.threads=[int]$Matches[1]
          $row.loadMs=[int]$Matches[2]
        }
      }
      $proc.Dispose()
    }
  }
  $row.totalMs=[math]::Round($row.totalMs,2)
  $row.p50Ms=Get-Percentile $row.samples.ms 0.5
  $row.p95Ms=Get-Percentile $row.samples.ms 0.95
  if ($row.totalMs -gt 0) { $row.realtime=[math]::Round($row.audioMs/$row.totalMs,2) }
  [pscustomobject]$row
}

function Save-ModelReport($Report,$Folder) {
  $rows=foreach ($r in $Report.runs) {
    $model=if ($r.lane -eq 'align') {'fa-zh 对齐'} else {'SenseVoice 转写'}
    $status=if ($r.ok) {'完成'} else {$r.error}
    $name=[Net.WebUtility]::HtmlEncode($r.adapter)
    "<tr><td>$model</td><td>$($r.device) $name</td><td>$status</td><td>$($r.loadMs)</td><td>$($r.coldMs)</td><td>$($r.totalMs)</td><td>$($r.p50Ms)</td><td>$($r.p95Ms)</td><td>$($r.realtime)×</td></tr>"
  }
  $stats=foreach ($lane in 'transcribe','align') {
    $pair=@($Report.runs | Where-Object { $_.lane -eq $lane -and $_.ok })
    $title=if ($lane -eq 'align') {'字级对齐'} else {'语音识别'}
    $value='数据不足'
    if ($pair.Count -eq 2 -and $pair[0].audioMs -eq $pair[1].audioMs -and $pair[1].totalMs -gt 0) {
      $value="$([math]::Round($pair[0].totalMs/$pair[1].totalMs,3))×"
    }
    "<strong>$title · $value</strong>"
  }
  $diff=@($Report.runs | Where-Object { $_.lane -eq 'transcribe' -and $_.device -eq 'GPU' } | ForEach-Object { $_.samples } | Where-Object { $_.sameText -eq $false }).Count
  $missing=@($Report.runs | Where-Object lane -eq 'align' | ForEach-Object { $_.samples } | Where-Object { !$_.complete }).Count
  $Report | ConvertTo-Json -Depth 8 -Compress | Set-Content -LiteralPath "$Folder/results.json" -Encoding UTF8
  @"
<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>HateCut 模型性能</title>
<style>body{max-width:1150px;margin:5% auto;padding:0 4%;font:16px/1.7 "Segoe UI",sans-serif;background:#f2f5f9;color:#132840}
table{border-collapse:collapse;background:white;width:100%}td,th{padding:12px;border-bottom:1px solid #dde4ee;text-align:left}
header{background:#143452;color:white;border-radius:12px;padding:20px;font-size:20px}strong{margin-right:3em}</style>
<h1>HateCut · 原生模型性能</h1><p>音频 $($Report.seconds) 秒 · CPU ORT $($Report.cpuOrt) · GPU ORT $($Report.gpuOrt)</p>
<header>$($stats -join ' ')</header><p>加速比 = CPU 耗时 ÷ GPU 耗时。大于 1 表示 GPU 更快。不同运行库版本也可能影响结果。</p>
<table><tr><th>模型</th><th>设备</th><th>状态</th><th>加载</th><th>首段含加载</th><th>预热后总计</th><th>P50</th><th>P95</th><th>实时倍速</th></tr>$($rows -join '')</table>
<p>耗时单位为毫秒。每组复用一个进程，先预热一段，再测全部片段。单次请求包含进程通信、读取 WAV、模型计算及后处理，不含 FFmpeg 解码。失败行只显示已完成部分。</p>
<p>已比较片段中，转写文本不同 $diff 段。两组对齐中返回字数不完整 $missing 段次。两端对齐使用相同的 CPU 转写文字，跳过无文字片段。设备名来自程序回执，不能说明全部算子都在 GPU 上执行。</p>
<p>详细数据见 results.json，原始诊断日志仅保存在本机。此测试不含项目、标点或并行调度。</p></html>
"@ | Set-Content -LiteralPath "$Folder/report.html" -Encoding UTF8
}

function Start-ModelTest {
  $root=Split-Path -Parent (Find-HateCut)
  $audio=$env:HC_SOURCE
  if (!$audio) { $audio="$root/intro-demo/recording.flac" }
  if (!(Test-Path -LiteralPath $audio -PathType Leaf)) { throw '找不到音频，请拖入音频文件。' }
  $model=$null
  foreach ($id in 'com.hatecut.desktop','com.podcasteditor.desktop') {
    $store="$env:LOCALAPPDATA/$id/components/windows-speech"
    if (!(Test-Path -LiteralPath "$store/win-speech.active")) { continue }
    $leaf=[IO.File]::ReadAllText("$store/win-speech.active").Trim()
    if ($leaf -match '^win-speech-[a-zA-Z0-9-]+$') {
      $model=[IO.Path]::GetFullPath("$store/$leaf")
      break
    }
  }
  foreach ($file in 'model.int8.onnx','tokens.txt','align.onnx') {
    if (!$model -or !(Test-Path -LiteralPath "$model/$file" -PathType Leaf)) { throw '请先在模型与组件安装转写和对齐模型。' }
  }
  $cpu="$root/PodcastSpeech"
  $gpu="$cpu/directml"
  $folder=Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) ("HateCut-Models-"+(Get-Date -Format yyyyMMdd-HHmmss-fff))
  $tmp=Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($folder)
  [void][IO.Directory]::CreateDirectory($tmp)
  try {
    Write-Host "报告目录 $folder"
    Write-Host '正在解码音频，测试期间请保持接通电源。'
    & "$root/PodcastMedia/ffmpeg.exe" -nostdin -v error -i $audio -map 0:a:0 -ac 1 -ar 16000 -f s16le "$tmp/audio.raw"
    if ($LASTEXITCODE) { throw '音频解码失败。' }
    $parts=@(Split-Pcm "$tmp/audio.raw" $tmp)
    if (!$parts.Count) { throw '音频过短。' }
    $report=[ordered]@{schema='hatecut-models-1';seconds=($parts | Measure-Object ms -Sum).Sum/1000
      cpuOrt=(Get-Item -LiteralPath "$cpu/onnxruntime.dll").VersionInfo.FileVersion
      gpuOrt=(Get-Item -LiteralPath "$gpu/onnxruntime.dll").VersionInfo.FileVersion
      runs=@()}
    $refText=@{}
    foreach ($lane in 'transcribe','align') {
      foreach ($dev in 'CPU','GPU') {
        $bin=if ($dev -eq 'GPU') {$gpu} else {$cpu}
        $report.runs+=Invoke-Model "$bin/podcast-speech.exe" $model $lane $dev $parts $refText $folder
        Save-ModelReport $report $folder
      }
    }
  } finally { Remove-Item -LiteralPath $tmp -Recurse -Force }
  Invoke-Item -LiteralPath "$folder/report.html"
  if ($upload -like 'http://*') {
    Write-Host "局域网接收地址 $upload"
    if ((Read-Host '仅发送 results.json 到上述 Mac？不含音频、原文、路径或原始日志。输入 Y 确认，回车跳过') -eq 'Y') {
      try {
        $body=[IO.File]::ReadAllBytes("$folder/results.json")
        Invoke-RestMethod -Uri $upload -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 25 -MaximumRedirection 0
        Write-Host '已传回 Mac。'
      } catch { Write-Warning "传输未确认。请保留 $folder/results.json" }
      [void](Read-Host '回车退出')
    }
  }
}
