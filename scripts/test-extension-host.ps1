param(
    [Parameter(Mandatory = $true)][string]$SvgZip,
    [Parameter(Mandatory = $true)][string]$PnmZip,
    [string]$PnmUpdateZip,
    [switch]$SkipTimeoutProbe
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$admin = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw '扩展 worker 禁止以管理员身份运行。请在普通权限终端执行此验收脚本。'
}

# All packages must be independently built SDK artifacts, not downloaded or installed on this computer.
$env:FILELANE_EXTENSION_TEST_SVG_ZIP = (Resolve-Path -LiteralPath $SvgZip).Path
$env:FILELANE_EXTENSION_TEST_PNM_ZIP = (Resolve-Path -LiteralPath $PnmZip).Path
if ($PnmUpdateZip) {
    $env:FILELANE_EXTENSION_TEST_PNM_UPDATE_ZIP = (Resolve-Path -LiteralPath $PnmUpdateZip).Path
} else {
    [Environment]::SetEnvironmentVariable('FILELANE_EXTENSION_TEST_PNM_UPDATE_ZIP', $null, 'Process')
}
Push-Location -LiteralPath (Join-Path $projectRoot 'src-tauri')
try {
    cargo test --offline --test extension_host_runtime -- --nocapture
    if ($LASTEXITCODE -ne 0) { throw '格式扩展包安全测试失败' }
    cargo test --offline --test extension_host_runtime independent_sdk_packages_use_real_runtime_and_existing_media_services -- --ignored --nocapture
    if ($LASTEXITCODE -ne 0) { throw '真实 SDK 包、IPC 和媒体流水线验收失败' }
    if (-not $SkipTimeoutProbe) {
        cargo test --offline --test extension_host_runtime timed_out_and_disabled_workers_release_processes -- --ignored --nocapture
        if ($LASTEXITCODE -ne 0) { throw '扩展 worker 超时和宿主停止验收失败' }
    }
} finally {
    Pop-Location
}
