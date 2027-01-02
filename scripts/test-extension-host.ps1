param(
    [Parameter(Mandatory = $true)][string]$SvgZip,
    [Parameter(Mandatory = $true)][string]$PnmZip,
    [string]$PnmUpdateZip,
    [string]$Report1Zip,
    [string]$Report2Zip,
    [string]$ReportUpdateZip,
    [string]$WaveformZip,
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
if ([bool]$Report1Zip -ne [bool]$Report2Zip) { throw '全模式测试需要同时指定 Report1Zip 与 Report2Zip。' }
if ($Report1Zip) {
    $env:FILELANE_EXTENSION_TEST_REPORT1_ZIP = (Resolve-Path -LiteralPath $Report1Zip).Path
    $env:FILELANE_EXTENSION_TEST_REPORT2_ZIP = (Resolve-Path -LiteralPath $Report2Zip).Path
    if ($ReportUpdateZip) { $env:FILELANE_EXTENSION_TEST_REPORT_UPDATE_ZIP = (Resolve-Path -LiteralPath $ReportUpdateZip).Path }
    else { [Environment]::SetEnvironmentVariable('FILELANE_EXTENSION_TEST_REPORT_UPDATE_ZIP', $null, 'Process') }
    if ($WaveformZip) { $env:FILELANE_EXTENSION_TEST_WAVEFORM_ZIP = (Resolve-Path -LiteralPath $WaveformZip).Path }
    else { [Environment]::SetEnvironmentVariable('FILELANE_EXTENSION_TEST_WAVEFORM_ZIP', $null, 'Process') }
}
Push-Location -LiteralPath (Join-Path $projectRoot 'src-tauri')
try {
    cargo test --locked --offline --test extension_host_runtime -- --nocapture
    if ($LASTEXITCODE -ne 0) { throw '格式扩展包安全测试失败' }
    cargo test --locked --offline --test extension_host_runtime independent_sdk_packages_use_real_runtime_and_existing_media_services -- --ignored --nocapture
    if ($LASTEXITCODE -ne 0) { throw '真实 SDK 包、IPC 和媒体流水线验收失败' }
    if ($PnmUpdateZip) {
        cargo test --locked --offline --test extension_host_runtime real_active_worker_survives_delivery_failures_and_index_recovery -- --ignored --exact --nocapture
        if ($LASTEXITCODE -ne 0) { throw '运行中扩展的独立升级、失败回滚、索引隔离与人工恢复验收失败' }
        cargo test --locked --offline --lib plugins::extension_host::catalog::tests::real_zip_bad_sha_and_identity_preserve_active_extension -- --ignored --exact --nocapture
        if ($LASTEXITCODE -ne 0) { throw '真实 ZIP 的 SHA-256/身份校验失败保留旧运行时验收失败' }
    }
    cargo test --locked --offline --lib plugins::extension_host::catalog::tests -- --nocapture
    if ($LASTEXITCODE -ne 0) { throw '扩展目录、下载体校验与包身份验收失败' }
    if (-not $SkipTimeoutProbe) {
        cargo test --locked --offline --test extension_host_runtime timed_out_and_disabled_workers_release_processes -- --ignored --nocapture
        if ($LASTEXITCODE -ne 0) { throw '扩展 worker 超时和宿主停止验收失败' }
    }
    if ($Report1Zip) {
        cargo test --locked --offline --test extension_host_modes real_tool_inspector_and_background_modes_with_cache_and_performance -- --ignored --nocapture
        if ($LASTEXITCODE -ne 0) { throw '工具、检查器、后台任务与性能验收失败' }
        if (-not $SkipTimeoutProbe) {
            cargo test --locked --offline --test extension_host_modes v2_probe_observes_bounded_queue_duplicate_ids_cache_timeout_and_cleanup -- --ignored --nocapture
            if ($LASTEXITCODE -ne 0) { throw '报告模式队列、缓存、超时和清理验收失败' }
        }
    }
} finally {
    Pop-Location
}
