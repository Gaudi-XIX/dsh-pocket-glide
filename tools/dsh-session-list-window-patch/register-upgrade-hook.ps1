# register-upgrade-hook.ps1 — DSH session/list 窗口补丁重打钩子
# 归属：dsh-pocket-glide（Pocket）仓库 tools/dsh-session-list-window-patch/。
# 临时兼容层：DSH 升级后自动重打（--check + --apply）；version-drift 表示锚点/白名单对不上新版本，
# 工具会 fail-loud 拒绝误打，此时更新本工具白名单/锚点后继续重打，不是放弃补丁。
# 只有开发者实机确认该补丁已不再需要时，才停止重打并撤掉本工具/接线。
#
# 2026-12-30 修复（postkill exit=1）：旧默认只认
# %ProgramFiles%\DeepSeek Harness，asar 找不到后 Write-Error 在 $ErrorActionPreference=Stop
# 下抛 WriteErrorException，postkill 只记最后 3 行，真正原因被吞。现在 asar 路径按
# 显式 -AsarPath > DSH_APP_ASAR > 卸载注册项 DisplayIcon > 常见安装布局 依次解析，
# 失败用 Write-Host 输出后 exit，不再抛异常。
param(
    [string]$AsarPath = ''
)

$ErrorActionPreference = 'Stop'

function Fail {
    param([string]$Message, [int]$Code = 1)
    Write-Host "错误：$Message"
    exit $Code
}

function Resolve-AsarPath {
    param([string]$Explicit)
    if ($Explicit) { return $Explicit }
    if ($env:DSH_APP_ASAR -and (Test-Path -LiteralPath $env:DSH_APP_ASAR)) { return $env:DSH_APP_ASAR }
    $candidates = @()
    $uninstallRoot = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
    if (Test-Path -LiteralPath $uninstallRoot) {
        foreach ($key in Get-ChildItem -LiteralPath $uninstallRoot -ErrorAction SilentlyContinue) {
            $props = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
            if ($null -ne $props -and $props.DisplayName -eq 'DeepSeek Harness' -and $props.DisplayIcon) {
                $exe = ($props.DisplayIcon -replace ',\d+\s*$', '').Trim('"')
                if ($exe) { $candidates += (Join-Path (Split-Path -Parent $exe) 'resources\app.asar') }
                break
            }
        }
    }
    if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'DeepSeek Harness\resources\app.asar') }
    if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'DeepSeek Harness\resources\app.asar') }
    if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\app.asar') }
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
    return ''
}

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$tool = Join-Path $here 'patch-session-list-window.mjs'
if (-not (Test-Path -LiteralPath $tool)) { Fail "找不到补丁工具 $tool" }

$AsarPath = Resolve-AsarPath -Explicit $AsarPath
if (-not $AsarPath) { Fail "找不到目标 asar：-AsarPath / DSH_APP_ASAR / 注册表 / 常见布局都未命中" }
if (-not (Test-Path -LiteralPath $AsarPath)) { Fail "找不到目标 asar $AsarPath" }

function Invoke-Tool {
    param([string[]]$Arguments)
    $output = & node $tool @Arguments 2>&1
    $code = $LASTEXITCODE
    $text = ($output | Out-String).TrimEnd()
    Write-Host $text
    return @{ Code = $code; Text = $text }
}

Write-Host "== --check ($AsarPath) =="
$check = Invoke-Tool @('--check', '--asar', $AsarPath)
if ($check.Code -ne 0) { Fail "--check 失败（exit $($check.Code)）" $check.Code }

if ($check.Text -notmatch 'missing') {
    if ($check.Text -match 'applied') {
        Write-Host '已是补丁态，无需重打。'
        exit 0
    }
    Fail '状态既非 missing 也非 applied' 1
}

Write-Host '== --apply =='
$apply = Invoke-Tool @('--apply', '--asar', $AsarPath)
if ($apply.Code -ne 0) { Fail "--apply 失败（exit $($apply.Code)）" $apply.Code }

Write-Host '== --check (after apply) =='
$verify = Invoke-Tool @('--check', '--asar', $AsarPath)
if ($verify.Code -ne 0) { Fail "apply 后复核失败（exit $($verify.Code)）" $verify.Code }
if ($verify.Text -notmatch 'applied') { Fail 'apply 后复核未报告 applied' 1 }

Write-Host '完成：补丁已落盘，重启 DeepSeek Harness 后生效。'
exit 0
