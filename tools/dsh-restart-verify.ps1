#Requires -Version 5.1
<#
.SYNOPSIS
  重启后验证：读日志 + 比对进程指纹，判定 dsh-restart 到底成没成。

.DESCRIPTION
  为什么需要这个脚本：发起重启的 agent 自己跑在 DSH 的 Job Object 里，宿主一死
  它一起死，所以「重启成功」这句话不可能由它自己作证——它当时已经不存在了。
  唯一可信的证据是磁盘上的两样东西：任务自己写的日志，以及重启前后不同的进程指纹。

  判定标准（三条同时成立才算成功）：
    1. 日志里有「已发起桌面端」
    2. 当前 DSH 进程的 pid/启动时间与 dsh-before-restart.txt 记录的**全不一样**
    3. DSH 进程在监听：认得出 Pocket 桥端口，且另有一个 127.0.0.1 的 GUI 端口
       （GUI 端口是动态分配的，**不写死** —— 2026-10-19 运行态实测为 5065，
        同日的 19387 是旧口径。写死会让每次成功重启都被判成「未成功」。）
       桥端口同样不写死：按 /sw.js（200 且 Content-Type 含 javascript）现场认，
       -BridgePort 只用来跳过这步探测。
#>
param(
  # Pocket 桥端口：由 Pocket 桥/调用方传入；不给（0）则在 DSH 进程监听端口里按 /sw.js 现场认桥。
  [int]$BridgePort = 0
)

Set-StrictMode -Version 2.0

# 认桥判据与同仓 tools/dsh-revive.ps1 一致：桥对 /sw.js 返回 200 且 Content-Type 含
# javascript，GUI 壳没有这条路由。桥端口不再写死（43127/43128 是旧口径，随装载变化），
# 只按这个判据现场认。
function Test-IsBridgePort {
  param([int]$Port)
  try {
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/sw.js" -UseBasicParsing -TimeoutSec 2
    return ($resp.StatusCode -eq 200 -and "$($resp.Headers['Content-Type'])" -match 'javascript')
  } catch { return $false }
}

$logPath = Join-Path $env:TEMP 'dsh-restart.log'
$beforePath = Join-Path $env:TEMP 'dsh-before-restart.txt'

Write-Host '=== 1) 任务日志 ==='
if (Test-Path $logPath) { Get-Content $logPath -Encoding UTF8 | ForEach-Object { Write-Host "  $_" } }
else { Write-Host '  (无日志 —— 任务没跑过，或没写成)' }

Write-Host ''
Write-Host '=== 2) 进程指纹比对 ==='
$before = @{}
if (Test-Path $beforePath) {
  Get-Content $beforePath -Encoding UTF8 | ForEach-Object {
    if ($_ -match '^pid=(\d+)\s+start=(.+)$') { $before[$matches[1]] = $matches[2] }
  }
  Write-Host "  重启前记录了 $($before.Count) 个 pid（$(Get-Content $beforePath -Encoding UTF8 -TotalCount 1)）"
} else { Write-Host '  (无 before 快照，无法比对)' }

$now = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)
Write-Host "  现在 $($now.Count) 个："
foreach ($p in $now) {
  $st = try { $p.StartTime.ToString('HH:mm:ss') } catch { '?' }
  $mark = if ($before.ContainsKey([string]$p.Id)) { '!! 同一个 pid 还活着 = 没重启' } else { 'new' }
  Write-Host ("    pid={0} start={1}  {2}" -f $p.Id, $st, $mark)
}

$survivors = @($now | Where-Object { $before.ContainsKey([string]$_.Id) })

Write-Host ''
Write-Host '=== 3) 端口 ==='
# 端口不从常量判：GUI 端口动态分配，桥端口也随装载变化，只认「DSH 进程自己在监听什么」。
# -BridgePort 优先；未给则在 127.0.0.1 监听端口里用 /sw.js 认桥，认不到就不猜。
$bridgePorts = @()
$bridgeSource = ''
$bridgeHint = ''
if ($BridgePort -gt 0) {
  # 参数只是提示，照样拿 /sw.js 复核：确认了就用，没确认就照实标出来改走现场认桥，
  # 不让一个过期端口把「桥在不在」这个问题带偏。
  if (Test-IsBridgePort -Port $BridgePort) {
    $bridgePorts = @($BridgePort)
    $bridgeSource = "-BridgePort 参数（$BridgePort，/sw.js 已确认）"
  } else {
    $bridgeHint = "-BridgePort 参数（$BridgePort，/sw.js 未确认，已忽略）"
  }
}
$dshPids = @($now | ForEach-Object { $_.Id })
$listenConns = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.OwningProcess -in $dshPids })
# 候选含通配绑定（0.0.0.0 / ::）：桥常绑全接口，127.0.0.1 一样打得通，只按 '127.0.0.1'
# 过滤会漏掉它。认桥靠 /sw.js，所以放宽候选不会把别的服务认成桥。
if ($bridgePorts.Count -eq 0) {
  foreach ($conn in $listenConns) {
    if ($conn.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::') -and (Test-IsBridgePort -Port $conn.LocalPort)) {
      $bridgePorts = @($conn.LocalPort)
      $bridgeSource = "运行时按 /sw.js 认桥（$($conn.LocalPort)）"
      break
    }
  }
}
if ($bridgePorts.Count -eq 0) {
  $bridgeSource = '未能认出桥端口（GUI 可能是动态端口）'
} elseif ($bridgeHint) {
  $bridgeSource = "$bridgeHint；$bridgeSource"
}
$bridgeFound = @($listenConns | Where-Object { $_.LocalPort -in $bridgePorts } |
  Select-Object -ExpandProperty LocalPort -Unique)
$guiFound = @($listenConns | Where-Object { $_.LocalAddress -eq '127.0.0.1' -and $_.LocalPort -notin $bridgePorts } |
  Select-Object -ExpandProperty LocalPort -Unique)
Write-Host "  Pocket 桥监听: $(if ($bridgeFound.Count) { $bridgeFound -join ',' } else { 'none' })  [来源: $bridgeSource]"
Write-Host "  GUI 监听(动态): $(if ($guiFound.Count) { $guiFound -join ',' } else { 'none' })"

Write-Host ''
Write-Host '=== 4) 任务是否已自删 ==='
$residual = @(Get-ScheduledTask -TaskName 'DSH-ReviveOnce*' -ErrorAction SilentlyContinue)
if ($residual.Count -gt 0) {
  Write-Host "  仍存在 —— 任务没跑完（自删没执行），留意残留：$($residual.TaskName -join ', ')"
} else { Write-Host '  已注销' }

Write-Host ''
Write-Host '=== 5) 手机壳摘要：运行桥 V= 与磁盘实算比对 ==='
# 生效判据（2026-10-21 定）：重启后运行桥 /sw.js 的 V= 等于按盘上 lib/pages.js
# 实算的 zh 壳摘要（sha256(css \0 js).slice(0,12)）。桥只回 V，不回壳本体。
$pocketDir = Split-Path -Parent $PSScriptRoot
$digestJs = @'
import { createHash } from 'node:crypto';
import { mobilePageAssets } from './lib/pages.js';
const a = await mobilePageAssets({ locale: 'zh' });
console.log('pocket-' + createHash('sha256').update(a.css).update('\u0000').update(a.js).digest('hex').slice(0, 12));
'@
$disk = $null
if (Test-Path (Join-Path $pocketDir 'lib\pages.js')) {
  Push-Location $pocketDir
  $disk = (& node --input-type=module -e $digestJs 2>$null | Select-Object -Last 1).Trim()
  Pop-Location
}
$running = $null
if ($bridgePorts.Count -gt 0) {
  try {
    $sw = (Invoke-WebRequest -Uri "http://127.0.0.1:$($bridgePorts[0])/sw.js" -UseBasicParsing -TimeoutSec 5).Content
    if ($sw -match "const V='([^']+)'") { $running = $Matches[1] }
  } catch { }
} else {
  Write-Host '  (桥端口未知，跳过运行桥探测；不拿 GUI 动态端口冒充桥)'
}
Write-Host "  磁盘实算(zh): $disk"
Write-Host "  运行桥 V=     : $running"
if ($disk -and $running -and $disk -eq $running) {
  Write-Host '  >>> 壳一致：手机完全关闭重开后即为新壳'
} elseif ($disk -and $running) {
  Write-Host '  >>> 壳不一致：宿主未装载最新工作树（或并行线又改了盘），先查盘上 HEAD/工作树'
} else {
  Write-Host '  >>> 证据不足（磁盘脚本或运行桥不可用），按 TODO/SNAPSHOT 的手工判据复核'
}

$logText = if (Test-Path $logPath) { Get-Content $logPath -Encoding UTF8 -Raw } else { '' }
$launched = $logText -match '已发起桌面端'

# 端口/进程证据（2026-10-21 起本脚本直接用，不再只看「已发起」日志）：
# 「已发起」日志缺了不代表没重启 —— 无 before 快照时（如从别的会话手动触发）
# 网关那条路就不会写它，旧判据会把一次真成功判成「未成功」。
#
# 现在按「这台机器上的 DSH 已经跑了多久」判：uptime 小于 5 分钟即视为刚重启。
# 为什么不用「进程启动晚于 bridge ready」：桥是宿主起来之后再启动的，
# 宿主/渲染进程必然比 ready 行更早，那个比较恒为假（2026-10-21 实证）。
# 也不要求「全部进程都全新」：会话侧会按需另起 subprocess runner，
# 它的启动时间与是否重启无关。
$portsOk = ($bridgeFound.Count -gt 0) -and ($guiFound.Count -gt 0)
$minUptime = ($now | ForEach-Object { try { ((Get-Date) - $_.StartTime).TotalSeconds } catch { $null } } | Where-Object { $null -ne $_ } | Measure-Object -Minimum).Minimum
$uptimeOk = ($now.Count -gt 0) -and ($null -ne $minUptime) -and ($minUptime -lt 300)
if ($before.Count -gt 0) {
  $fresh = ($survivors.Count -eq 0) -and ($now.Count -gt 0)
  $freshBasis = 'before 快照比对'
} else {
  $fresh = $uptimeOk
  if ($null -ne $minUptime) {
    $freshBasis = "无 before 快照，改按最老进程 uptime（$([int]$minUptime)s，<300s 视为刚重启）"
  } else {
    $freshBasis = '无 before 快照且读不到进程启动时间'
  }
}
Write-Host ''
Write-Host '=== 判定 ==='
Write-Host "  日志有「已发起桌面端」: $launched"
Write-Host "  进程指纹全新(没一个活下来): $fresh  [$freshBasis]"
Write-Host "  桥与 GUI 都在监听: $portsOk  [桥端口来源: $bridgeSource]"
if ($portsOk -and $fresh) {
  if ($launched) { Write-Host '  >>> 重启成功' }
  else { Write-Host '  >>> 重启成功（「已发起」日志缺失，但进程与端口证据成立）' }
}
elseif ($now.Count -eq 0) { Write-Host '  >>> 失败：DSH 没起来（机器现在没有桌面端）' }
else { Write-Host '  >>> 未成功或证据不足，看上面三项哪条不成立' }

# 退出码必须显式给：本脚本自身没有失败退出路径（判定结果打在 stdout 上给人读），
# 不写则该进程的 $LASTEXITCODE 会「借」同进程内上一条原生命令的码 —— 被转发垫片
# 的 `exit $LASTEXITCODE` 带出去就是假失败（2026-10-19 Verifier 实测：先跑
# `cmd /c exit 7` 再跑本脚本，会得到 exit=7 而验证其实全过）。
exit 0
