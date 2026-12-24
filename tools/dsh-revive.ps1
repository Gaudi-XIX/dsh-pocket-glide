#Requires -Version 5.1
<#
.SYNOPSIS
  一次性重启执行体：关掉 DSH → 拉起桌面端 → 等就位 → 推一条「已重启」→ 注销自己。

.DESCRIPTION
  本脚本由一次性计划任务 DSH-ReviveOnce 拉起（不是从 DSH 内部起），因为实测
  DSH 的子进程树同在一个 Windows Job Object 内且 CREATE_BREAKAWAY_FROM_JOB 被
  静默收编 —— 从 DSH 里 spawn 的东西会跟着宿主一起死，拉不起任何东西。
  Task Scheduler 的服务进程在 Job 之外，是唯一可靠的「外人」。

  「杀宿主」也放在这里做：发起方（dsh-restart-now.ps1）是 DSH 的子孙，
  由它动手会把自己一起带走。

  跑完自己注销；日志留在 %TEMP%\dsh-restart.log。

.PARAMETER HostExePath
  宿主自己的 exe 绝对路径。正常路径由 Pocket 桥经 dsh-restart-now.ps1 传下来；
  人工直接跑时不给，本脚本从运行中的宿主进程取 .Path；两级都取不到就 fail-closed 退出 3。

.PARAMETER BridgePort
  Pocket 桥的真端口。不给（0）时在 DSH 进程的监听端口里用 GET /sw.js 认桥。

.PARAMETER TaskName
  发起方用的实际任务名。dsh-restart-now.ps1 按时间戳起名并传下来，本脚本跑完按这个名字
  注销自己；不给时回落到 DSH-ReviveOnce（人工直跑不受影响）。

.PARAMETER PostKillScript
  停止宿主后、拉起前要执行的 PowerShell 脚本（绝对路径）。宿主本来就没在跑时同样执行；
  -Rehearse 或强杀后仍有残留进程时跳过，并在日志里写明原因。

.PARAMETER DryRun
  只打印解析出的 exe 与桥端口及其来源后退出 0：不关进程、不注册任务、不推送。

.EXAMPLE
  powershell -File .\dsh-revive.ps1 -DryRun
  powershell -File .\dsh-revive.ps1 -DryRun -HostExePath '<宿主 exe 的绝对路径>' -BridgePort <桥端口>
#>
[CmdletBinding()]
param(
  [switch]$SkipPush,
  [switch]$Rehearse,
  # 跳过「投影缓存分批清理」这一步（正常重启不必给；排查/演练时用）。
  [switch]$SkipProjCachePrune,
  # 跳过「@deepseek-ai/dsh-client-connection 补齐」这一步（宿主启动必需插件，
  # 正常重启不必给；排查/演练时用）。
  [switch]$SkipClientConnectionFallback,
  [int]$GraceWaitSec = 5,
  [int]$KillWaitSec = 40,
  [int]$UpWaitSec = 180,
  # 可选钩子：在「关掉 DSH 之后、拉起之前」执行。用来做只能趁宿主停止时干的活
  # （例如改 C:\Users\toast\.dsh\storages\workspace.json 的工作区路径 —— 运行中改
  # 会被宿主内存态回写还原，2026-10-19 18:02 实测）。不给就走原行为，一行不变。
  [string]$PostKillScript = '',
  # 宿主自己的 exe 绝对路径：由 Pocket 桥在 arming 时刻经命令行传下来（那一刻宿主
  # 必然活着）。人工直接跑本脚本时不给，由下面「运行时解析」从运行中的宿主进程取。
  [string]$HostExePath = '',
  # Pocket 桥的真端口：同样由桥传下来。不给（0）时在 DSH 进程的监听端口里用 /sw.js 认桥。
  [int]$BridgePort = 0,
  # 发起方用的实际任务名：dsh-restart-now.ps1 现在按时间戳起名并传过来，
  # 本脚本跑完按这个名字注销自己。不给时回落到旧名字，人工直跑不受影响。
  [string]$TaskName = 'DSH-ReviveOnce',
  # 只打印解析出的 exe 与桥端口及其来源，然后退出：不关任何进程、不注册任务、不推送。
  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# 宿主 exe 与桥端口都不写死：正常路径由 Pocket 桥在 arming 时刻经 -HostExePath /
# -BridgePort 传下来（那一刻宿主必然活着）；人工直接跑本脚本时两者为空，由下面
# 「运行时解析」现场枚举回落（宿主还活着就一定能找到）。
$exePath     = $HostExePath
$exeSource   = if ($HostExePath) { '-HostExePath 参数' } else { '' }
$bridgePorts = @()
if ($BridgePort -gt 0) { $bridgePorts = @($BridgePort) }
$taskName    = $TaskName
# 推送脚本住在消费方那一侧（pocket\tools\），因为它整条行为都来自 pocket\lib\ ——
# 放在本目录会变成「脚本在这儿、lib 写死在别处」，一搬家就断。2026-10-11 搬迁。
$selfDir     = Split-Path -Parent $MyInvocation.MyCommand.Path
$pushScript  = Join-Path $selfDir 'dsh-push-notice.mjs'
$logPath     = Join-Path $env:TEMP 'dsh-restart.log'

function Log {
  param([string]$Message)
  $line = "{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  # 显式 UTF8：本脚本由计划任务用 powershell.exe(5.1) 跑，Add-Content 默认按系统
  # ANSI(GBK) 落盘，事后按 UTF8 读就是乱码。而这份日志是唯一证据（任务里没有终端
  # 可回显），乱码等于没证据。
  try { Add-Content -LiteralPath $logPath -Value $line -Encoding utf8 } catch { }
  Write-Host $line
}

function Test-PortOpen {
  param([string]$Address, [int]$Port)
  # 参数名不能叫 $Host —— 那是 PowerShell 的自动变量。
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $task = $client.ConnectAsync($Address, $Port)
    if (-not $task.Wait(1200)) { return $false }
    return $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

# 认桥：桥对 /sw.js 公开返回 200 application/javascript（lib/bridge.js:5867），
# GUI 壳没有这条路由（本机实测 404）。没有 -BridgePort 时靠它把桥从监听端口里挑出来。
function Test-IsBridgePort {
  param([int]$Port)
  try {
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/sw.js" -UseBasicParsing -TimeoutSec 2
    return ($resp.StatusCode -eq 200 -and "$($resp.Headers['Content-Type'])" -match 'javascript')
  } catch { return $false }
}

function Get-DshPids {
  # 必须 `return ,@(...)`：PowerShell 会把函数输出**枚举摊平**，`@(42)` 到调用侧变成标量
  # Int32、`@()` 变成 $null —— 在 Set-StrictMode -Version Latest 下取 .Count 直接抛
  # 「在此对象上找不到属性"Count"」。2026-10-09 11:30:28 那次「关掉没拉起」就是这个抛：
  # 抛出点在杀进程之后、拉起之前，机器被留在已死且无人拉的状态。逗号包一层可保住数组。
  # 宿主 exe 已知（脚本作用域 $exePath 非空，正常路径 arming 端必传 -HostExePath）时按 exe 路径匹配：
  # 宿主改名后进程名会变，再按写死名探测会返回 0，PostKill gate 就会在宿主活着时误判「已停」。
  if ($script:exePath) {
    $byPath = @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
      $hit = $false
      try { $hit = ($_.Path -ieq $exePath) } catch { $hit = $false }
      if ($hit) { $_.Id }
    })
    if ($byPath.Count -gt 0) { return ,@($byPath) }
  }
  return ,@(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
}

function Initialize-DshWindowNative {
  try {
    if (-not ('DshReviveUser32' -as [type])) {
      Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class DshReviveUser32 {
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  public static IntPtr[] VisibleWindows(uint[] pids) {
    var targets = new HashSet<uint>();
    if (pids != null) { foreach (var p in pids) { targets.Add(p); } }
    var found = new List<IntPtr>();
    if (targets.Count == 0) { return found.ToArray(); }
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (targets.Contains(pid) && IsWindowVisible(hWnd)) { found.Add(hWnd); }
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  public static bool IsAlive(IntPtr hWnd) { return hWnd != IntPtr.Zero && IsWindow(hWnd); }
  public static bool IsMinimized(IntPtr hWnd) { return hWnd != IntPtr.Zero && IsWindow(hWnd) && IsIconic(hWnd); }
  public static bool Minimize(IntPtr hWnd) { return ShowWindow(hWnd, 6); }
  public static uint GetPid(IntPtr hWnd) { uint pid; GetWindowThreadProcessId(hWnd, out pid); return pid; }
}
'@
    }
    return $true
  } catch {
    Log "[warn] 窗口最小化：加载 user32 接口失败，跳过窗口看守：$($_.Exception.Message)"
    return $false
  }
}

function Update-DshWindowWatch {
  param($State)
  if ($null -eq $State -or -not $State.ApiReady) { return }
  try {
    $now = Get-Date
    $currentPids = Get-DshPids
    $targetPids = @($currentPids | Where-Object { $_ -notin $State.BaselinePids })
    $handles = @()
    if ($targetPids.Count -gt 0) {
      $handles = @([DshReviveUser32]::VisibleWindows([uint32[]]$targetPids))
    }
    $State.VisibleCount = $handles.Count
    $State.LastHandles = @($handles)
    if ($handles.Count -eq 0) {
      $State.AllMinimized = $false
      $State.StableSince = $null
      return
    }
    $State.Found = $true
    foreach ($handle in $handles) {
      if (-not [DshReviveUser32]::IsAlive($handle)) { continue }
      if ([DshReviveUser32]::IsMinimized($handle)) { continue }
      $hwnd = [int64]$handle
      $winPid = [DshReviveUser32]::GetPid($handle)
      $seenBefore = $State.MinimizedHandles.ContainsKey($hwnd)
      $shown = [DshReviveUser32]::Minimize($handle)
      Start-Sleep -Milliseconds 150
      if ([DshReviveUser32]::IsMinimized($handle)) {
        $State.Actions++
        $State.StableSince = Get-Date
        $State.MinimizedHandles[$hwnd] = $true
        if ($seenBefore) {
          Log ("窗口最小化：目标窗口再次 show/restore（hwnd=0x{0:X} pid={1}），再次执行 ShowWindow(SW_MINIMIZE)，核验 IsIconic=True。" -f $hwnd, $winPid)
        } else {
          Log ("窗口最小化：发现目标窗口 hwnd=0x{0:X} pid={1}，执行 ShowWindow(SW_MINIMIZE)，核验 IsIconic=True。" -f $hwnd, $winPid)
        }
      } elseif (($now - $State.LastWarnAt).TotalSeconds -ge 3) {
        $State.LastWarnAt = $now
        Log ("[warn] 窗口最小化：目标窗口 hwnd=0x{0:X} pid={1} 执行 ShowWindow(SW_MINIMIZE) 后核验 IsIconic=False（ShowWindow 返回 {2}），稍后重试。" -f $hwnd, $winPid, $shown)
      }
    }
    $aliveHandles = @()
    $aliveCount = 0
    $allIconic = $true
    foreach ($handle in $handles) {
      if (-not [DshReviveUser32]::IsAlive($handle)) { continue }
      $aliveCount++
      $aliveHandles += $handle
      if (-not [DshReviveUser32]::IsMinimized($handle)) { $allIconic = $false }
    }
    $State.VisibleCount = $aliveCount
    $State.LastHandles = @($aliveHandles)
    $State.AllMinimized = ($aliveCount -gt 0 -and $allIconic)
    if (-not $State.AllMinimized) {
      $State.StableSince = $null
    } elseif ($null -eq $State.StableSince) {
      $State.StableSince = Get-Date
    }
  } catch {
    $State.AllMinimized = $false
    $State.StableSince = $null
    $now = Get-Date
    if (($now - $State.LastWarnAt).TotalSeconds -ge 3) {
      $State.LastWarnAt = $now
      Log "[warn] 窗口最小化：枚举或压下窗口异常（本轮跳过）：$($_.Exception.Message)"
    }
  }
}

function Wait-DshWindowMinimized {
  param($State, [int]$AppearSec = 20, [int]$StableSec = 6)
  if ($null -eq $State -or $State.Done) { return }
  try {
    $started = Get-Date
    $appearDeadline = $started.AddSeconds($AppearSec)
    $hardDeadline = $appearDeadline.AddSeconds($StableSec)
    $exitDeadline = $appearDeadline
    $State.StableSince = $null
    while ($true) {
      Update-DshWindowWatch -State $State
      $now = Get-Date
      if ($State.Found -and $State.AllMinimized) {
        if ($null -eq $State.StableSince) { $State.StableSince = $now }
        $stableDue = $State.StableSince.AddSeconds($StableSec)
        if ($now -ge $stableDue) {
          $State.Done = $true
          $hwnds = @($State.LastHandles | ForEach-Object { '0x{0:X}' -f ([int64]$_) }) -join ','
          Log ("窗口最小化核验成功：hWnd={0} IsIconic=True，连续稳定 {1}s（看守期间最小化动作 {2} 次）。" -f $hwnds, $StableSec, $State.Actions)
          return
        }
        if ($exitDeadline -lt $stableDue) {
          $exitDeadline = if ($stableDue -lt $hardDeadline) { $stableDue } else { $hardDeadline }
        }
      } else {
        $State.StableSince = $null
        if ($State.Found -and $exitDeadline -lt $now.AddSeconds($StableSec)) {
          $candidate = $now.AddSeconds($StableSec)
          $exitDeadline = if ($candidate -lt $hardDeadline) { $candidate } else { $hardDeadline }
        }
      }
      if ($now -ge $exitDeadline) { break }
      Start-Sleep -Milliseconds 250
    }
    if (-not $State.Found) {
      Log ("[warn] 窗口最小化：等待 {0}s 未发现新 DSH 可见顶层窗口，放弃看守并按原流程继续。" -f $AppearSec)
    } else {
      Log ("[warn] 窗口最小化：核验超时（窗口未连续稳定处于 IsIconic=True 达 {0}s），放弃看守并按原流程继续。" -f $StableSec)
    }
  } catch {
    Log "[warn] 窗口最小化：看守循环异常，已跳过并按原流程继续：$($_.Exception.Message)"
  }
}

function Remove-OwnTask {
  # 用完即走：成败都要走到，否则机器上留一个待命条目。
  try {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  } catch { }
}

# 运行时解析：参数没给 exe 时，趁宿主还活着从它的进程取 .Path（人工直跑本脚本的路径）。
# 放在关进程之前——关完就再也问不到了。取不到不在此处报错，留给下面的 fail-closed 门。
if (-not $exePath) {
  # Get-DshPids 用 `return ,@(...)` 保住数组，但在 foreach 的输入位上仍会被摊平成
  # 「一个元素＝整个数组」；先落到变量再进循环，循环变量才是一个 pid。
  $resolvePids = Get-DshPids
  foreach ($procId in $resolvePids) {
    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if ($proc -and $proc.Path) {
      $exePath   = $proc.Path
      $exeSource = "运行时识别（$($proc.ProcessName) 进程）"
      break
    }
  }
}
if (-not $exeSource) { $exeSource = '未识别' }
$bridgeSource = if ($bridgePorts.Count -gt 0) { '-BridgePort 参数' } else { '运行时枚举（/sw.js 认桥）' }

if ($DryRun) {
  $portsText = if ($bridgePorts.Count -gt 0) { $bridgePorts -join ', ' } else { '运行时枚举' }
  Write-Host "[dry-run] 宿主 exe：$exePath（来源：$exeSource）"
  Write-Host "[dry-run] 桥端口：$portsText（来源：$bridgeSource）"
  if ($exePath) {
    $probeCount = @(Get-DshPids).Count
    Write-Host "[dry-run] 按宿主 exe 路径识别到的进程数：$probeCount"
  }
  Write-Host '[dry-run] 不会关任何进程、不会注册任务、不会推送。'
  exit 0
}

try {
  Log '── revive 开始 ──'

  # 1) 关掉当前进程
  #    整段自兜异常：11:30:28 那次就是这里抛（`.Count` 摊平）⇒ 直接跳到最外层 catch
  #    ⇒ 第 2 步的拉起没执行 ⇒ 机器停在「已死且无人拉」。关与拉之间不允许任何异常穿透。
  try {
    $pids = Get-DshPids
  if ($Rehearse) {
    Log "[rehearse] 跳过关闭（当前 $($pids.Count) 个 DSH 进程一个不动）。"
  } elseif ($pids.Count -eq 0) {
    Log 'DSH 没在跑，跳过关闭。'
  } else {
    Log "关闭 DSH：$($pids -join ', ')"
    # 两段式（P2，2026-10-12 段一验证成立后改入）：先试优雅通道、只短等 $GraceWaitSec，
    # 没退再强杀。依据：
    # - WM_CLOSE 实测（2026-10-09 09:43:52）被 DSH 拦成「收到后台」，不是退出通道——
    #   这段大概率等满 5s 就过；留着它是因为真正能退的托盘通道只能人在 UI 里点，
    #   脚本够不着，而未来版本若把 WM_CLOSE 修成真退出，这里自动受益，代价仅 5 秒。
    # - 托盘退出实测（2026-10-12 12:34 那次重启）：logs/ 零新增 crash 文件、进程清零——
    #   「正常退出被记成 crash」只是窗口 X／强杀路径的记账缺陷，优雅退出不受影响。
    # - 会话数据是 append-only 的 session.v4.jsonl.zstd，实测强杀后重启仍完整续写。
    foreach ($procId in $pids) {
      $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
      if ($p -and $p.MainWindowHandle -ne 0) { $null = $p.CloseMainWindow() }
    }
    $graceDeadline = (Get-Date).AddSeconds($GraceWaitSec)
    while ((Get-Date) -lt $graceDeadline) {
      if ((Get-DshPids).Count -eq 0) { break }
      Start-Sleep -Seconds 1
    }
    $left = Get-DshPids
    if ($left.Count -eq 0) {
      Log '优雅通道退出成功。'
    } else {
      Log "优雅通道 ${GraceWaitSec}s 没退干净（预期内：WM_CLOSE 被 DSH 拦成收到后台），转强杀。"
      foreach ($procId in $left) {
        Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
      }
      $deadline = (Get-Date).AddSeconds($KillWaitSec)
      while ((Get-Date) -lt $deadline) {
        if ((Get-DshPids).Count -eq 0) { break }
        Start-Sleep -Seconds 2
      }
      $left = Get-DshPids
      if ($left.Count -gt 0) {
        Log "[warn] 强杀后仍有残留：$($left -join ', ')"
      }
    }
    Log 'DSH 已关闭。'

    # 清理累积的 dsh-auth-* cookies（防止 127.0.0.1 端口随机累积突破 16KB 导致 431 启动崩溃）
    try {
      $cleanScript = Join-Path $selfDir 'clean-auth-cookies.mjs'
      if (Test-Path -LiteralPath $cleanScript) {
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $cleanOut = (& node $cleanScript 2>&1) -join ' | '
        $cleanExit = $LASTEXITCODE
        $ErrorActionPreference = $prevPref
        Log "Cookie 清理结果：$cleanOut (exit=$cleanExit)"
      }
    } catch {
      Log "[warn] Cookie 清理抛错，仍继续拉起：$($_.Exception.Message)"
    }
  }
  } catch {
    # 关闭阶段无论出什么错，都必须往下走到第 2 步的拉起。
    Log "[warn] 关闭阶段抛错，仍继续拉起：$($_.Exception.Message)"
  }

  # 钩子：宿主已停、还没拉起。放在关闭分支之外，任务触发时 DSH 已经不在跑也要执行；
  # 否则搬迁类钩子会被整段跳过（2026-12-19 20:05 实测：DSH 没在跑时迁移未执行）。
  # 跳过也落一条日志：静默跳过会让「钩子没跑」事后与「钩子跑了没效果」分不开。
  # 整段自兜异常，绝不让它穿透到下面的「拉起」。
  if ($Rehearse -and $PostKillScript) {
    Log '[rehearse] 跳过 PostKill 钩子（演练不动宿主）。'
  } elseif ($PostKillScript -and (Get-DshPids).Count -eq 0) {
    Log "执行 PostKill 钩子：$PostKillScript"
    try {
      if (-not (Test-Path -LiteralPath $PostKillScript)) {
        throw "钩子脚本不存在: $PostKillScript"
      }
      $prevPref = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      $hookOut = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $PostKillScript 2>&1) -join ' | '
      $hookExit = $LASTEXITCODE
      $ErrorActionPreference = $prevPref
      Log "PostKill 结果：$hookOut (exit=$hookExit)"
    } catch {
      Log "[warn] PostKill 钩子抛错，仍继续拉起：$($_.Exception.Message)"
    }
  } elseif ($PostKillScript) {
    Log '[warn] 宿主仍有残留进程，跳过 PostKill 钩子（不在运行中搬迁）。'
  }

  # 1.5) 投影缓存分批清理（2026-12-01）
  #     官方 dsh-storage-json 的 per-record loadAll 无并发上限：session_projcache
  #     的记录数超过约 8000 时，宿主启动会同时开满 8192 个 fd 而 EMFILE/EBADF 崩溃。
  #     这份缓存是派生数据（never an authority，fail-soft），所以趁宿主已停把它压到
  #     「最近 4000 个会话」的量级，其余每 100 个一批搬进固定备份目录；只搬 *.json，
  #     不动 sessions 本体。任何失败只告警，绝不阻止下面的拉起。
  if ($Rehearse) {
    Log '[rehearse] 跳过投影缓存清理。'
  } elseif ($SkipProjCachePrune) {
    Log '跳过投影缓存清理（-SkipProjCachePrune）。'
  } else {
    try {
      $pruneScript = Join-Path $selfDir 'dsh-projcache-prune.mjs'
      if (-not (Test-Path -LiteralPath $pruneScript)) {
        Log "[warn] 找不到 $pruneScript，跳过投影缓存清理。"
      } elseif ((Get-DshPids).Count -gt 0) {
        Log '[warn] 宿主仍有残留进程，跳过投影缓存清理（不在运行中搬它的缓存）。'
      } else {
        # 还原必须放 finally：& node 抛终止性异常（node 不在 PATH）时控制流直接跳
        # 外层 catch，写在成功路径上的还原永不执行，后续「拉起桌面端」整段就会在
        # ErrorActionPreference=Continue 下跑，真实错误被降级成不 Log 不终止的静默半成。
        $prevPref = $ErrorActionPreference
        try {
          $ErrorActionPreference = 'Continue'
          $pruneOut = (& node $pruneScript --keep 4000 2>&1) -join ' | '
          $pruneExit = $LASTEXITCODE
        } finally {
          $ErrorActionPreference = $prevPref
        }
        Log "投影缓存清理结果：$pruneOut (exit=$pruneExit)"
      }
    } catch {
      Log "[warn] 投影缓存清理抛错，仍继续拉起：$($_.Exception.Message)"
    }
  }

  # 1.6) 补齐 @deepseek-ai/dsh-client-connection（2026-12-02）
  #     该包在 profile 里已退役（package.json 不留任何依赖条目），但它是宿主启动必需：
  #     解析不到就是 "1 required plugin did not activate" 的启动失败；而 pnpm 每次
  #     install/update 都把它当孤儿移进 node_modules/.ignored。所以趁宿主已停，从官方
  #     asar 现读版本再补齐——版本永远跟 asar 走，绝不写死成某个版本号。
  #     失败只告警，绝不阻止下面的拉起。
  if ($Rehearse) {
    Log '[rehearse] 跳过 client-connection 补齐。'
  } elseif ($SkipClientConnectionFallback) {
    Log '跳过 client-connection 补齐（-SkipClientConnectionFallback）。'
  } else {
    try {
      $fallbackScript = Join-Path $selfDir 'dsh-client-connection-fallback.mjs'
      if (-not (Test-Path -LiteralPath $fallbackScript)) {
        Log "[warn] 找不到 $fallbackScript，跳过 client-connection 补齐。"
      } else {
        $prevPref = $ErrorActionPreference
        try {
          $ErrorActionPreference = 'Continue'
          # DSH_HOME 不保证被计划任务继承（setx 的变量只有新开的进程才看得到），
          # 所以显式解析数据根再传 --profile，不靠环境继承——否则 profile 解析到
          # %USERPROFILE%\.dsh 而静默 skip，包没补上、下次启动照样崩。
          $dshDataRoot = $env:DSH_HOME
          if (-not $dshDataRoot) { $dshDataRoot = [Environment]::GetEnvironmentVariable('DSH_HOME', 'User') }
          if (-not $dshDataRoot) { $dshDataRoot = Join-Path $env:USERPROFILE '.dsh' }
          $profileDir = Join-Path $dshDataRoot 'profiles\desktop'
          $ccArgs = @($fallbackScript, '--profile', $profileDir, '--json')
          if ($exePath) { $ccArgs += @('--host-exe', $exePath) }
          $ccOut = (& node @ccArgs 2>&1) -join ' | '
          $ccExit = $LASTEXITCODE
        } finally {
          $ErrorActionPreference = $prevPref
        }
        Log "client-connection 补齐结果 (exit=$ccExit): $ccOut"
      }
    } catch {
      Log "[warn] client-connection 补齐抛错，仍继续拉起：$($_.Exception.Message)"
    }
  }

  # 2) 拉起桌面端
  $windowWatch = $null
  if ($Rehearse) {
    Log '[rehearse] 跳过杀进程与拉起，只验触发/等待/推送/自删这条链。'
  } else {
    if (-not $exePath -or -not (Test-Path -LiteralPath $exePath)) {
      Log "[fail] 找不到宿主 exe（-HostExePath 未给、运行时也没识别到）：'$exePath'，终止。"
      Remove-OwnTask
      exit 3
    }
    # 经 explorer 代发，而不是直接 Start-Process：
    # 实测裸调时新进程的父进程是发起者（一个控制台进程），于是 DSH 继承了那个
    # 控制台；等计划任务的 powershell 退场后，conhost 成了「父死子活」的僵尸窗口
    # ——不再输出，也不会自己关（2026-10-09 实测：屏幕上留着一个乱码的 powershell 窗口）。
    # explorer 本身无控制台，经它 exec 出来的进程 ppid=explorer，与本次控制台彻底无关。
    # 拉起前记下已有 DSH pid 作为基线：只看守本次新起的进程，不碰强杀残留的旧窗口。
    $windowBaselinePids = @()
    try {
      $windowBaselinePids = Get-DshPids
    } catch {
      Log "[warn] 窗口最小化：记录拉起前进程失败，放弃窗口看守：$($_.Exception.Message)"
      $windowBaselinePids = $null
    }
    Start-Process -FilePath 'explorer.exe' -ArgumentList "`"$exePath`"" | Out-Null
    Log '已发起桌面端（经 explorer，不继承控制台）。'
    if ($null -ne $windowBaselinePids) {
      try {
        if (Initialize-DshWindowNative) {
          $windowWatch = @{
            ApiReady = $true
            BaselinePids = @($windowBaselinePids)
            Found = $false
            Done = $false
            Actions = 0
            VisibleCount = 0
            AllMinimized = $false
            StableSince = $null
            LastWarnAt = [datetime]::MinValue
            LastHandles = @()
            MinimizedHandles = @{}
          }
        }
      } catch {
        Log "[warn] 窗口最小化：初始化看守失败，跳过窗口看守：$($_.Exception.Message)"
        $windowWatch = $null
      }
    }
  }

  # 3) 等就位
  $state = $null
  $deadline = (Get-Date).AddSeconds($UpWaitSec)
  $gui = $false; $bridge = $false
  while ((Get-Date) -lt $deadline) {
    $currentPids = Get-DshPids
    if ($currentPids.Count -gt 0) {
      $listenConns = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.OwningProcess -in $currentPids }

      if (-not $bridge) {
        if ($bridgePorts.Count -gt 0) {
          # 端口由桥传下来：先认监听表，认不到再探一次 TCP（端口被别的进程占着也算就位过）。
          $foundBridge = $listenConns | Where-Object { $_.LocalPort -in $bridgePorts } | Select-Object -First 1
          if ($foundBridge) {
            $bridge = $true
            Log "Pocket 桥就位：$($foundBridge.LocalPort)"
          } elseif (Test-PortOpen -Address '127.0.0.1' -Port $bridgePorts[0]) {
            $bridge = $true
            Log "Pocket 桥就位：$($bridgePorts[0])"
          }
        } else {
          # 没给端口：在 DSH 进程的监听端口里用 /sw.js 认桥（GUI 壳没有这条路由）。
          foreach ($listenConn in $listenConns) {
            if (Test-IsBridgePort -Port $listenConn.LocalPort) {
              $bridgePorts = @($listenConn.LocalPort)
              $bridge = $true
              Log "Pocket 桥就位：$($listenConn.LocalPort)"
              break
            }
          }
        }
      }

      if (-not $gui) {
        # GUI 端口由宿主动态分配，没有可写死的值：
        # 排除 Pocket 桥端口后，探测 DSH 进程在 127.0.0.1 上监听的端口
        $candidateGui = $listenConns | Where-Object {
          $_.LocalAddress -eq '127.0.0.1' -and $_.LocalPort -notin $bridgePorts
        } | Select-Object -First 1
        if ($candidateGui -and (Test-PortOpen -Address '127.0.0.1' -Port $candidateGui.LocalPort)) {
          $gui = $true
          Log "桌面端就位：$($candidateGui.LocalPort)"
        }
      }
    }
    if ($gui -and $bridge) { break }
    if ($null -ne $windowWatch) {
      try {
        Update-DshWindowWatch -State $windowWatch
      } catch {
        Log "[warn] 窗口最小化：就位等待期间观察异常，已跳过本轮：$($_.Exception.Message)"
      }
    }
    Start-Sleep -Seconds 3
  }

  $ok = $gui -and $bridge
  if (-not $ok) {
    Log "[timeout] 没等到全部就位：gui=$gui bridge=$bridge（仍然会推一条，写明实况）"
  } else {
    Log '桌面端与 Pocket 桥都在。'
  }

  # 4) 推「已重启」
  if ($SkipPush) {
    Log '跳过推送。'
  } elseif (-not (Test-Path -LiteralPath $pushScript)) {
    Log "[warn] 找不到 $pushScript，跳过推送。"
  } else {
    # 语气规则（用户 2026-10-18 定：页面文案归页面，微信推送归推送）。
    # 微信推送恢复直白功能通知，横幅扫一眼即知。文艺台词落在手机加载页面与重连页。
    $title = if ($ok) { 'DSH 已重启' } else { 'DSH 已重启（未完全就位）' }
    # 正文说明原因并指路后续动作。
    $body  = if ($ok) {
      "DSH 已重启，Pocket 已就绪。`n回复任意消息推送新地址。"
    } else {
      "gui=$gui bridge=$bridge，请回电脑看一眼。"
    }
    Log "推送：$title"
    # 把退出码写进日志并说明语义：dsh-push-notice.mjs 的 exit=2 是「渠道未配置、
    # 正常跳过」，不是故障。不标注的话，日后看日志会把一次成功的重启误读成推送坏了。
    # 2026-10-11 修正：原注释说「原生命令非零退出默认不抛」在 PS 5.1 下不成立——
    # $ErrorActionPreference='Stop' 时，2>&1 合并进来的 stderr 行会变成 ErrorRecord
    # 并在第一行就抛 NativeCommandError（推送脚本的日志行走 stderr），于是推送明明
    # 成功（message_id 已回），脚本却被甩进 catch、日志写成 [error]、任务结果恒为 1。
    # 这里局部降为 Continue，收完输出再恢复 Stop。
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $out = (& node $pushScript $title $body 2>&1) -join ' | '
    $pushExit = $LASTEXITCODE
    $ErrorActionPreference = $prevPref
    $pushMeaning = switch ($pushExit) {
      0 { '已送达' }
      2 { '渠道未配置，正常跳过' }
      default { '未送达' }
    }
    Log "推送结果：$out (exit=$pushExit = $pushMeaning)"
  }

  # 5) 注销自己
  Remove-OwnTask

  # 5.5) 推送与自注销均已完成后的窗口看守（纯旁路保障：全部异常只告警，绝不回外层 catch/exit 1，不改 $ok/退出码）。
  #      特意放在步骤 4/5 之后：推送与 Remove-OwnTask 的时点、顺序保持原样，不被窗口出现/稳定/超时等待拖住。
  #      端口就位可能早于 navigateMain 后的 window.show()，且启动流程仍可能再次 show/restore；
  #      因此就位后继续有界看守：等窗口出现并压到最小，再连续核验 6s；不出现最多等 20s，
  #      超时只告警。仅正常拉起路径有 $windowWatch（-Rehearse 不建、-DryRun 提前退出）。
  if ($null -ne $windowWatch) {
    try {
      Wait-DshWindowMinimized -State $windowWatch -AppearSec 20 -StableSec 6
    } catch {
      Log "[warn] 窗口最小化：看守阶段异常，已跳过并按原流程结束：$($_.Exception.Message)"
    }
  }

  Log '── revive 结束，任务已注销 ──'
  exit $(if ($ok) { 0 } else { 4 })
}
catch {
  Log "[error] $($_.Exception.Message)"
  Remove-OwnTask
  exit 1
}
