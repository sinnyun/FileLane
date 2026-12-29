#Requires -Version 5.1
# Builds and opens FileLane with embedded frontend assets (no Vite server).
# This launcher never requests administrator privileges itself; the app can
# request normal Windows consent after reading its explicit per-user preference.
[CmdletBinding()]
param([switch]$Build)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$exe = Join-Path $root 'src-tauri\target\release\filelane.exe'
$stamp = Join-Path $root 'src-tauri\target\release\.filelane-static-build'
try {
    if (Get-Process -Name filelane -ErrorAction SilentlyContinue) {
        throw '请先保存工作并正常关闭当前 FileLane，再启动。启动器不会关闭任何现有程序。'
    }
    if (-not $Build -and (Test-Path -LiteralPath $exe) -and (Test-Path -LiteralPath $stamp)) {
        # Only use a cache explicitly created by this embedded build entrypoint.
        $last = (Get-Item -LiteralPath $stamp).LastWriteTimeUtc
        $inputs = @(
            (Join-Path $root 'src'), (Join-Path $root 'src-tauri\src'),
            (Join-Path $root 'src-tauri\Cargo.toml'), (Join-Path $root 'src-tauri\Cargo.lock'),
            (Join-Path $root 'src-tauri\build.rs'), (Join-Path $root 'src-tauri\tauri.conf.json'),
            (Join-Path $root 'src-tauri\capabilities'), (Join-Path $root 'src-tauri\icons'),
            (Join-Path $root 'package.json'), (Join-Path $root 'bun.lock'),
            (Join-Path $root 'index.html'), (Join-Path $root 'vite.config.ts'),
            (Join-Path $root 'tsconfig.app.json'), (Join-Path $root 'tsconfig.json')
        )
        $Build = $null -ne ($inputs | ForEach-Object {
            Get-ChildItem -LiteralPath $_ -Recurse -File -ErrorAction SilentlyContinue
        } | Where-Object { $_.LastWriteTimeUtc -gt $last } | Select-Object -First 1)
    }
    else { $Build = $true }
    if ($Build) {
        Push-Location -LiteralPath $root
        try {
            Write-Host '构建内嵌静态界面（无需开启 Vite 服务）…'
            & bun run build
            if ($LASTEXITCODE -ne 0) { throw "前端构建失败（$LASTEXITCODE）" }
            Write-Host '构建本地发布程序（使用已安装依赖和增量缓存）…'
            & cargo build --release --offline --manifest-path src-tauri/Cargo.toml --target-dir src-tauri/target --features custom-protocol
            if ($LASTEXITCODE -ne 0) { throw "发布构建失败（$LASTEXITCODE）" }
            if (-not (Test-Path -LiteralPath $exe)) { throw '未找到预期的 FileLane 发布程序。' }
            [IO.File]::WriteAllText($stamp, 'Embedded frontend: custom-protocol')
        } finally { Pop-Location }
    }
    Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe)
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    [void](Read-Host '按回车关闭')
    exit 1
}
