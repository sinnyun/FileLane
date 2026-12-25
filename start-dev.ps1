#Requires -Version 5.1
[CmdletBinding()]
param(
    [int]$Port = 5173
)

$ErrorActionPreference = 'Continue'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$Workspace = $PSScriptRoot
Set-Location -LiteralPath $Workspace

$env:RUST_LOG = 'info'
$env:RUST_BACKTRACE = '1'

function Write-Banner {
    Write-Host '============================================================' -ForegroundColor Cyan
    Write-Host '  FileLane 一键开发服务启动器（调试模式）' -ForegroundColor Cyan
    Write-Host '============================================================' -ForegroundColor Cyan
    Write-Host "[信息] 项目目录  : $Workspace"
    Write-Host "[信息] 监控端口  : $Port"
    Write-Host "[调试] RUST_LOG  : $($env:RUST_LOG)"
    Write-Host "[调试] Backtrace : $($env:RUST_BACKTRACE)"
    Write-Host ''
}

function Pause-BeforeExit {
    param(
        [int]$Code = 0,
        [string]$Reason = ''
    )
    Write-Host ''
    Write-Host '============================================================' -ForegroundColor DarkGray
    if ($Code -ne 0) {
        Write-Host "[错误] $Reason（退出码：$Code）" -ForegroundColor Red
        Write-Host '[调试] 终端已保持打开，方便排查上方日志。' -ForegroundColor Yellow
    } else {
        Write-Host "[完成] $Reason" -ForegroundColor Green
    }
    Write-Host '============================================================' -ForegroundColor DarkGray
    [void](Read-Host '按回车键关闭窗口')
    exit $Code
}

function Get-PortListeners {
    param([int]$TargetPort)
    try {
        return @(Get-NetTCPConnection -LocalPort $TargetPort -State Listen -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty OwningProcess -Unique |
            Where-Object { $_ -and $_ -gt 0 })
    } catch {
        $pids = @()
        $lines = netstat -ano -p tcp | Select-String -Pattern ":$TargetPort\s+.*LISTENING\s+(\d+)$"
        foreach ($line in $lines) {
            if ($line.Matches.Count -gt 0) {
                $pidVal = [int]$line.Matches[0].Groups[1].Value
                if ($pidVal -gt 0 -and ($pids -notcontains $pidVal)) {
                    $pids += $pidVal
                }
            }
        }
        return $pids
    }
}

try {
    Write-Banner

    Write-Host '[步骤 1/4] 检查本地开发环境与工具链...' -ForegroundColor Cyan
    $bunCmd = Get-Command bun -ErrorAction SilentlyContinue
    if (-not $bunCmd) {
        Pause-BeforeExit -Code 1 -Reason '未在 PATH 中找到 Bun，请先安装 Bun (https://bun.sh)'
    }
    Write-Host "[调试] bun   : $((& bun --version 2>&1) -join ' ')" -ForegroundColor Gray

    if (Get-Command cargo -ErrorAction SilentlyContinue) {
        Write-Host "[调试] cargo : $((& cargo -V 2>&1) -join ' ')" -ForegroundColor Gray
    } else {
        Write-Host '[警告] 未检测到 cargo，Tauri 桌面端可能无法编译启动。' -ForegroundColor Yellow
    }
    Write-Host ''

    Write-Host "[步骤 2/4] 监控端口 $Port 占用情况..." -ForegroundColor Cyan
    $listenerPids = Get-PortListeners -TargetPort $Port
    if ($listenerPids.Count -eq 0) {
        Write-Host "[信息] 端口 $Port 当前空闲。" -ForegroundColor Green
    } else {
        foreach ($procId in $listenerPids) {
            $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $procId" -ErrorAction SilentlyContinue
            if ($procInfo) {
                Write-Host "[警告] 端口 $Port 被进程占用 -> PID: $procId | 名称: $($procInfo.Name)" -ForegroundColor Yellow
                if ($procInfo.CommandLine) {
                    Write-Host "[调试] 命令行: $($procInfo.CommandLine)" -ForegroundColor DarkYellow
                }
            } else {
                Write-Host "[警告] 端口 $Port 被进程占用 -> PID: $procId" -ForegroundColor Yellow
            }

            Write-Host "[信息] 正在终止进程树 PID $procId ..." -ForegroundColor Yellow
            & taskkill /F /T /PID $procId | Out-Null
            if ($LASTEXITCODE -ne 0) {
                Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
            }
        }

        Start-Sleep -Milliseconds 800
        $remaining = Get-PortListeners -TargetPort $Port
        if ($remaining.Count -gt 0) {
            Pause-BeforeExit -Code 1 -Reason "清理后端口 $Port 仍被占用（PID: $($remaining -join ', ')），请尝试以管理员身份运行"
        }
        Write-Host "[信息] 端口 $Port 已成功释放。" -ForegroundColor Green
    }
    Write-Host ''

    Write-Host '[步骤 3/4] 检查残留的 FileLane 桌面端进程...' -ForegroundColor Cyan
    $leftovers = @(Get-Process -Name 'filelane' -ErrorAction SilentlyContinue)
    if ($leftovers.Count -gt 0) {
        foreach ($proc in $leftovers) {
            Write-Host "[警告] 发现残留进程 filelane.exe (PID: $($proc.Id))，正在关闭..." -ForegroundColor Yellow
            Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        }
        Write-Host '[信息] 残留桌面端进程已清理。' -ForegroundColor Green
    } else {
        Write-Host '[信息] 未发现残留的 filelane.exe 进程。' -ForegroundColor Green
    }
    Write-Host ''

    Write-Host '[步骤 4/4] 正在启动 FileLane 开发服务界面（bun run dev）...' -ForegroundColor Cyan
    Write-Host '============================================================' -ForegroundColor Cyan
    Write-Host ''

    & bun run dev
    $devExitCode = $LASTEXITCODE

    if ($devExitCode -ne 0) {
        Pause-BeforeExit -Code $devExitCode -Reason '开发服务异常退出'
    } else {
        Pause-BeforeExit -Code 0 -Reason '开发服务已正常停止'
    }
} catch {
    Write-Host ''
    Write-Host "[异常详情] $($_.Exception.Message)" -ForegroundColor Red
    Write-Host $_.ScriptStackTrace -ForegroundColor DarkRed
    Pause-BeforeExit -Code 1 -Reason '启动过程发生未捕获异常'
}
