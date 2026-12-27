# register-upgrade-hook.ps1 — DSH session/list 窗口补丁重打钩子
# 归属：dsh-pocket-glide（Pocket）仓库 tools/dsh-session-list-window-patch/。
# 临时兼容层：DSH 升级后自动重打（--check + --apply）；version-drift 表示锚点/白名单对不上新版本，
# 工具会 fail-loud 拒绝误打，此时更新本工具白名单/锚点后继续重打，不是放弃补丁。
# 只有开发者实机确认该补丁已不再需要时，才停止重打并撤掉本工具/接线。
param(
    [string]$AsarPath = ''
)

$ErrorActionPreference = 'Stop'

if (-not $AsarPath) {
    $AsarPath = if ($env:DSH_APP_ASAR) { $env:DSH_APP_ASAR } elseif ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'DeepSeek Harness\resources\app.asar' } else { 'C:\Program Files\DeepSeek Harness\resources\app.asar' }
}

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$tool = Join-Path $here 'patch-session-list-window.mjs'

if (-not (Test-Path -LiteralPath $tool)) {
    Write-Error "错误：找不到补丁工具 $tool"
    exit 1
}

if (-not (Test-Path -LiteralPath $AsarPath)) {
    Write-Error "错误：找不到目标 asar $AsarPath"
    exit 1
}

function Invoke-Tool {
    param([string[]]$Arguments)
    $output = & node $tool @Arguments 2>&1
    $code = $LASTEXITCODE
    $text = ($output | Out-String).TrimEnd()
    Write-Host $text
    return @{ Code = $code; Text = $text }
}

Write-Host "== --check =="
$check = Invoke-Tool @('--check', '--asar', $AsarPath)
if ($check.Code -ne 0) {
    Write-Error "错误：--check 失败（exit $($check.Code)）"
    exit $check.Code
}

if ($check.Text -notmatch 'missing') {
    if ($check.Text -match 'applied') {
        Write-Host "已是补丁态，无需重打。"
        exit 0
    }
    Write-Error "错误：状态既非 missing 也非 applied"
    exit 1
}

Write-Host "== --apply =="
$apply = Invoke-Tool @('--apply', '--asar', $AsarPath)
if ($apply.Code -ne 0) {
    Write-Error "错误：--apply 失败（exit $($apply.Code)）"
    exit $apply.Code
}

Write-Host "== --check (after apply) =="
$verify = Invoke-Tool @('--check', '--asar', $AsarPath)
if ($verify.Code -ne 0) {
    Write-Error "错误：apply 后复核失败（exit $($verify.Code)）"
    exit $verify.Code
}
if ($verify.Text -notmatch 'applied') {
    Write-Error "错误：apply 后复核未报告 applied"
    exit 1
}

Write-Host "完成：补丁已落盘，重启 DeepSeek Harness 后生效。"
exit 0
