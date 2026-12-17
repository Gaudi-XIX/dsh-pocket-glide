#Requires -Version 5.1
<#
.SYNOPSIS
  宿主重启后的窗口取样：切日志、数 401/mux、报覆盖度、给四档判定。

.DESCRIPTION
  把「重启后 60 分钟窗口内 harness answered 401 / mux downlink lost 是否归零」
  从手抄 awk 变成一件可复跑的件。重启仍由用户发起：本脚本只读日志，只写
  -OutFile 指定的路径，不含任何重启动作。

  四档判定（优先级自上而下，命中即停）：
    FAIL(1)       窗口内出现 401 或 mux downlink lost
    PENDING(2)    窗口还没满
    NO-TRAFFIC(3) 满窗且 0/0，但窗口内没有日志行，或没有 Pocket bridge ready
    PASS(0)       满窗且 0/0，且窗口内既有行、也有桥启动行
  参数/锚点/日志文件失败一律 exit 4，不产出判定档：取样器自己坏了不能被读成结论。

  为什么是四档不是三档：纯 0/0 单独看没有意义——桥可能压根没起来，日志可能根本
  没写；窗口内行数与 bridge ready 命中数把「无活动的 0」与「有活动的 0」分开报。
#>
param(
  # T0：宿主重启时刻，ISO-8601。空＝取宿主进程最早的 StartTime。
  [string]$Anchor = '',
  # 窗口分钟数，默认 60；小于 1 视为参数错误。
  [int]$WindowMin = 60,
  # 日志路径；空＝按 DSH_HOME 解析链（进程 env → 用户级 → $HOME\.dsh）。
  [string]$LogPath = '',
  # 窗口完整性判定的注入点，语义同 -Anchor；空＝当前时刻。
  [string]$Now = '',
  # stdout 输出单个 JSON 对象（纯 ASCII）。
  [switch]$Json,
  # 非空则把同一 JSON 写到该路径（UTF-8 无 BOM，末尾一个换行）。
  [string]$OutFile = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# pocket.log 的 t 由 lib/file-log.js 的 new Date().toISOString() 产出，定宽 24 字符
# ⇒ 窗口切分用 ordinal 字符串比较即可：字典序＝时序，省掉 2000+ 次逐行 Parse。
$LINE_PATTERN = '^\{"t":"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)"'
$M401 = 'harness answered 401'; $MUX = 'mux downlink lost'; $READY = 'Pocket bridge ready'

function Format-InstantText([datetimeoffset]$value) {
  $utc = $value.ToUniversalTime()
  return $utc.ToString('yyyy-MM-ddTHH:mm:ss.fff', [System.Globalization.CultureInfo]::InvariantCulture) + 'Z'
}

function ConvertTo-Instant([string]$text) {
  return [datetimeoffset]::Parse($text.Trim(), [System.Globalization.CultureInfo]::InvariantCulture)
}

function Escape-Json([string]$text) {
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  foreach ($ch in $text.ToCharArray()) {
    $code = [int]$ch
    if ($ch -eq '"') { [void]$sb.Append('\"') }
    elseif ($ch -eq '\') { [void]$sb.Append('\\') }
    elseif ($code -lt 32 -or $code -gt 126) { [void]$sb.Append(('\u{0:x4}' -f $code)) }
    else { [void]$sb.Append($ch) }
  }
  [void]$sb.Append('"')
  return $sb.ToString()
}

function Json-TextOrNull($value) {
  if ($null -eq $value) { return 'null' }
  return (Escape-Json ([string]$value))
}

function Show-Text($value) {
  if ($null -eq $value) { return '(none)' }
  return [string]$value
}

$scannedUtcText = Format-InstantText ([datetimeoffset]::Now)
$anchorText = ''; $windowEndText = ''; $nowText = ''; $anchorSource = ''
$elapsedMin = 0; $windowFull = $false
$count401 = 0; $muxLost = 0; $windowLines = 0; $bridgeReady = 0
$windowFirstT = $null; $windowLastT = $null
$fileLines = 0; $fileBytes = 0; $fileLastT = $null
$fileCount401 = 0; $fileCountMux = 0; $fileCountBridge = 0
$unparsableLines = 0; $duplicatesDropped = 0
$logPathText = ''; $logPathSource = ''
$scannedNames = New-Object System.Collections.ArrayList

function Write-JsonObject([string]$verdict, [int]$code, [string]$reason) {
  $fields = New-Object System.Collections.ArrayList
  if ($verdict -ne '') { [void]$fields.Add('"verdict":' + (Escape-Json $verdict)) }
  [void]$fields.Add('"exitCode":' + $code)
  [void]$fields.Add('"reason":' + (Escape-Json $reason))
  [void]$fields.Add('"anchorUtc":' + (Escape-Json $anchorText)); [void]$fields.Add('"windowEndUtc":' + (Escape-Json $windowEndText))
  [void]$fields.Add('"nowUtc":' + (Escape-Json $nowText)); [void]$fields.Add('"anchorSource":' + (Escape-Json $anchorSource))
  [void]$fields.Add('"windowMin":' + $WindowMin); [void]$fields.Add('"elapsedMin":' + $elapsedMin)
  if ($windowFull) { [void]$fields.Add('"windowFull":true') } else { [void]$fields.Add('"windowFull":false') }
  [void]$fields.Add('"count401":' + $count401); [void]$fields.Add('"muxLost":' + $muxLost)
  [void]$fields.Add('"windowLines":' + $windowLines); [void]$fields.Add('"bridgeReady":' + $bridgeReady)
  [void]$fields.Add('"windowFirstT":' + (Json-TextOrNull $windowFirstT)); [void]$fields.Add('"windowLastT":' + (Json-TextOrNull $windowLastT))
  [void]$fields.Add('"fileLines":' + $fileLines); [void]$fields.Add('"fileBytes":' + $fileBytes)
  [void]$fields.Add('"fileLastT":' + (Json-TextOrNull $fileLastT))
  [void]$fields.Add('"fileCount401":' + $fileCount401); [void]$fields.Add('"fileCountMux":' + $fileCountMux)
  [void]$fields.Add('"fileCountBridgeReady":' + $fileCountBridge)
  [void]$fields.Add('"unparsableLines":' + $unparsableLines); [void]$fields.Add('"duplicatesDropped":' + $duplicatesDropped)
  [void]$fields.Add('"logPath":' + (Escape-Json $logPathText)); [void]$fields.Add('"logPathSource":' + (Escape-Json $logPathSource))
  $names = @($scannedNames | ForEach-Object { Escape-Json $_ })
  [void]$fields.Add('"filesScanned":[' + ($names -join ',') + ']'); [void]$fields.Add('"scannedUtc":' + (Escape-Json $scannedUtcText))
  return '{' + ($fields -join ',') + '}'
}

function Write-JsonFile([string]$path, [string]$text) {
  $encoding = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($path, $text + "`n", $encoding)
}

function Stop-ToolError([string]$reason) {
  $text = Write-JsonObject '' 4 $reason
  if ($Json) { Write-Output $text }
  if ($OutFile -ne '') { Write-JsonFile $OutFile $text }
  if (-not $Json) { Write-Output ("verdict: (none) exit=4 reason={0}" -f $reason) }
  exit 4
}

# ── 1) 定 T0 ─────────────────────────────────────────────────────────────────
if ($WindowMin -lt 1) { Stop-ToolError 'bad-arg' }
if ($Anchor -ne '') {
  try { $anchorDto = ConvertTo-Instant $Anchor } catch { Stop-ToolError 'bad-arg' }
  $anchorSource = '-Anchor'
} else {
  $earliest = $null
  foreach ($proc in @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)) {
    try { $started = $proc.StartTime } catch { continue }
    if ($null -eq $earliest -or $started -lt $earliest) { $earliest = $started }
  }
  if ($null -eq $earliest) { Stop-ToolError 'anchor-unresolved' }
  $anchorDto = [datetimeoffset]$earliest
  $anchorSource = 'process-starttime'
}
if ($Now -ne '') {
  try { $nowDto = ConvertTo-Instant $Now } catch { Stop-ToolError 'bad-arg' }
} else {
  $nowDto = [datetimeoffset]::Now
}
$anchorText = Format-InstantText $anchorDto
$windowEndDto = $anchorDto.AddMinutes($WindowMin)
$windowEndText = Format-InstantText $windowEndDto
$nowText = Format-InstantText $nowDto
$elapsedMin = [int][math]::Floor(($nowDto - $anchorDto).TotalMinutes)
$windowFull = ($nowDto -ge $windowEndDto)

# ── 2) 定日志面 ──────────────────────────────────────────────────────────────
if ($LogPath -ne '') {
  $logPathText = $LogPath; $logPathSource = '-LogPath'
} else {
  $dataHome = ''
  if ($null -ne $env:DSH_HOME) { $dataHome = $env:DSH_HOME.Trim() }
  if ($dataHome -ne '') {
    $logPathSource = 'env'
  } else {
    $userHome = ''
    $userLevel = [Environment]::GetEnvironmentVariable('DSH_HOME', 'User')
    if ($null -ne $userLevel) { $userHome = $userLevel.Trim() }
    if ($userHome -ne '') { $dataHome = $userHome; $logPathSource = 'env-user' }
    else { $dataHome = Join-Path $HOME '.dsh'; $logPathSource = 'default' }
  }
  $logPathText = Join-Path (Join-Path (Join-Path $dataHome 'pocket') 'logs') 'pocket.log'
}
# 文件缺失不等于「窗口内零行」：前者 exit 4，后者才是 NO-TRAFFIC 的判据。
if (-not (Test-Path -LiteralPath $logPathText -PathType Leaf)) { Stop-ToolError 'log-missing' }

# ── 3) 扫窗口 ────────────────────────────────────────────────────────────────
# live + .1-.3 全扫（60 分钟窗口可能跨一次轮转）；基线计数只算 live。
$scanPlan = New-Object System.Collections.ArrayList
[void]$scanPlan.Add(@{ Path = $logPathText; Name = (Split-Path -Leaf $logPathText) + ' (baseline)'; Live = $true })
for ($i = 1; $i -le 3; $i++) {
  $rotated = $logPathText + '.' + $i
  if (Test-Path -LiteralPath $rotated -PathType Leaf) {
    [void]$scanPlan.Add(@{ Path = $rotated; Name = (Split-Path -Leaf $rotated); Live = $false })
  }
}
$seen = @{}
foreach ($entry in $scanPlan) {
  [void]$scannedNames.Add([string]$entry.Name)
  $isLive = [bool]$entry.Live
  if ($isLive) { $fileBytes = (Get-Item -LiteralPath $entry.Path).Length }
  foreach ($line in @(Get-Content -LiteralPath $entry.Path -Encoding UTF8)) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    if ($isLive) { $fileLines++ }
    if ($line -match $LINE_PATTERN) {
      $t = $matches[1]
      $ident = $t
      if ($line -match '"level":"([^"]*)"') { $ident = $ident + '|' + $matches[1] }
      $msgAt = $line.IndexOf('"message":')
      if ($msgAt -ge 0) { $ident = $ident + '|' + $line.Substring($msgAt) }
      if ($isLive) {
        if ($line.Contains($M401)) { $fileCount401++ }
        if ($line.Contains($MUX)) { $fileCountMux++ }
        if ($line.Contains($READY)) { $fileCountBridge++ }
        $fileLastT = $t
      }
      if ([string]::CompareOrdinal($t, $anchorText) -ge 0 -and [string]::CompareOrdinal($t, $windowEndText) -lt 0) {
        if ($seen.ContainsKey($ident)) {
          $duplicatesDropped++
        } else {
          $seen[$ident] = 1
          $windowLines++
          if ($line.Contains($M401)) { $count401++ }
          if ($line.Contains($MUX)) { $muxLost++ }
          if ($line.Contains($READY)) { $bridgeReady++ }
          if ($null -eq $windowFirstT -or [string]::CompareOrdinal($t, $windowFirstT) -lt 0) { $windowFirstT = $t }
          if ($null -eq $windowLastT -or [string]::CompareOrdinal($t, $windowLastT) -gt 0) { $windowLastT = $t }
        }
      }
    } else {
      $unparsableLines++
    }
  }
}

# ── 4) 判定 ──────────────────────────────────────────────────────────────────
if ($count401 -gt 0 -or $muxLost -gt 0) { $verdict = 'FAIL'; $reason = 'counts-nonzero'; $exitCode = 1 }
elseif (-not $windowFull) { $verdict = 'PENDING'; $reason = 'window-incomplete'; $exitCode = 2 }
elseif ($windowLines -eq 0) { $verdict = 'NO-TRAFFIC'; $reason = 'no-window-lines'; $exitCode = 3 }
elseif ($bridgeReady -eq 0) { $verdict = 'NO-TRAFFIC'; $reason = 'no-bridge-ready'; $exitCode = 3 }
else { $verdict = 'PASS'; $reason = 'clean'; $exitCode = 0 }

# ── 5) 输出 ──────────────────────────────────────────────────────────────────
$jsonText = Write-JsonObject $verdict $exitCode $reason
if ($Json) { Write-Output $jsonText }
if ($OutFile -ne '') { Write-JsonFile $OutFile $jsonText }
if (-not $Json) {
  Write-Output ("window: anchor={0} ({1}) end={2} now={3} windowMin={4} elapsedMin={5} full={6}" -f `
      $anchorText, $anchorSource, $windowEndText, $nowText, $WindowMin, $elapsedMin, $windowFull)
  Write-Output ("counts: count401={0} muxLost={1}" -f $count401, $muxLost)
  Write-Output ("coverage: windowLines={0} bridgeReady={1} first={2} last={3} fileLines={4} fileBytes={5} fileLast={6}" -f `
      $windowLines, $bridgeReady, (Show-Text $windowFirstT), (Show-Text $windowLastT), $fileLines, $fileBytes, (Show-Text $fileLastT))
  Write-Output ("verdict: {0} exit={1} reason={2}" -f $verdict, $exitCode, $reason)
}
exit $exitCode
