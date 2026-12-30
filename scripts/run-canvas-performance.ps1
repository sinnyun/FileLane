#Requires -Version 5.1
<#
.SYNOPSIS
Run FileLane's isolated native canvas performance tests without touching real projects.
.EXAMPLE
.\scripts\run-canvas-performance.ps1 -Profile Quick
.EXAMPLE
.\scripts\run-canvas-performance.ps1 -Profile Standard -Variant p6-current -Build
.EXAMPLE
.\scripts\run-canvas-performance.ps1 -Profile Full -Variant p6-native -Build -NativeOnly
.EXAMPLE
.\scripts\run-canvas-performance.ps1 -Profile Quick -FixtureOnly -Variant fixture-check
#>
[CmdletBinding()]
param(
    [ValidateSet('Smoke','Quick','Standard','Full')][string]$Profile = 'Quick',
    [ValidatePattern('^[a-z0-9][a-z0-9-]*$')][string]$Variant = 'production2',
    [switch]$Build,
    [switch]$NativeOnly,
    [switch]$FixtureOnly,
    [switch]$PlanOnly,
    [switch]$NoScreenshots,
    [ValidateRange(0.5,10)][double]$Duration = 1.5,
    [string]$PythonCommand = 'python'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
function New-Step([string]$Scenario,[string]$Sizes,[string]$Modes,[int]$Repeat=1) {
    [pscustomobject]@{scenario=$Scenario;sizes=$Sizes;modes=$Modes;repeat=$Repeat}
}
$plan = @()
if ($Profile -eq 'Smoke') {
    $plan += New-Step 'standard' '1000' 'fit'
} elseif ($Profile -eq 'Quick') {
    $plan += New-Step 'standard' '1000,5000' 'fit'
    $plan += New-Step 'compact' '10000' 'fit'
} else {
    $plan += New-Step 'standard' '100,1000,5000,10000' 'fit,edit'
    $plan += New-Step 'compact' '10000' 'fit'
    $plan += New-Step 'mixed-empty' '1000,5000' 'fit'
    $plan += New-Step 'mixed-cluster' '10000' 'fit'
    if ($Profile -eq 'Full') {
        $plan += New-Step 'mixed-empty' '5000' 'fit' 3
        $plan += New-Step 'mixed-interleaved' '10000' 'fit'
        $plan += New-Step 'dense' '1000' 'fit'
        $plan += New-Step 'guard' '1000' 'fit'
    }
}
if ($NativeOnly -and -not $Build) {
    throw '-NativeOnly is a build-time choice. Use -Build -NativeOnly with a new Variant, or select an existing native-only Variant.'
}
if ($FixtureOnly -and $Build) { throw '-FixtureOnly and -Build cannot be combined.' }
$exe = Join-Path $root "src-tauri\target\debug\filelane-p6-$Variant.exe"
if ($Build -and (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw "Isolated variant '$Variant' already exists. Use a new -Variant when building changed source; do not overwrite the frozen reference."
}

if ($PlanOnly) {
    Write-Host "Profile: $Profile; Variant: $Variant; Build: $Build; NativeOnly: $NativeOnly; FixtureOnly: $FixtureOnly"
    Write-Host "Expected isolated executable: $exe"
    $plan | Format-Table -AutoSize
    return
}
if (-not (Get-Command $PythonCommand -ErrorAction SilentlyContinue)) {
    throw "Python command not found: $PythonCommand"
}
$resultsRoot = Join-Path $root 'performance-results'
[IO.Directory]::CreateDirectory($resultsRoot) | Out-Null
$lockPath = Join-Path $resultsRoot '.performance-run.lock'
try {
    $gate = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
} catch {
    throw 'Another performance run holds the local test lock. Wait for it to finish. Do not kill existing processes.'
}
$envNames = @('PYTHONDONTWRITEBYTECODE','CARGO_NET_OFFLINE','FILELANE_HYBRID','FILELANE_HYBRID_MIXED','FILELANE_HYBRID_EXPERIMENT','FILELANE_P6_LEGACY_READER')
$previous = @{}
foreach ($name in $envNames) { $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$shortId = [Guid]::NewGuid().ToString('N').Substring(0,8)
$runDir = Join-Path $resultsRoot "$stamp-$Variant-$($Profile.ToLowerInvariant())-$shortId"
$manifestPath = Join-Path $runDir 'run-manifest.json'
$encoding = [Text.UTF8Encoding]::new($false)
$manifest = [ordered]@{
    createdAt = (Get-Date).ToString('o'); profile = $Profile; variant = $Variant
    fixtureOnly = [bool]$FixtureOnly; buildRequested = [bool]$Build; nativeOnlyBuild = [bool]$NativeOnly
    executable = "src-tauri/target/debug/filelane-p6-$Variant.exe"; sha256 = $null
    python = $null; dependencyVersions = $null; requestedDurationMs = [math]::Round($Duration * 1000)
    protocol = 'V5 nonblocking observer + same model-target physical hover'; status = 'running'; steps = @()
}
function Save-Manifest { [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 12), $encoding) }
function Get-TextHash([string]$Value) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($encoding.GetBytes($Value))) -replace '-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
}
function Get-SourceState {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { return @{available=$false} }
    $head = ((& git -C $root rev-parse HEAD 2>$null) -join '')
    if ($LASTEXITCODE -ne 0) { return @{available=$false} }
    $branch = ((& git -C $root rev-parse --abbrev-ref HEAD 2>$null) -join '')
    $status = @(& git -C $root status --porcelain=v1 --untracked-files=normal)
    $trackedDiff = @(& git -C $root diff HEAD --no-ext-diff --binary)
    return [ordered]@{
        available=$true;head=$head;branch=$branch;dirty=($status.Count -gt 0)
        changedStatusEntries=$status.Count;untrackedStatusEntries=@($status | Where-Object { $_ -match '^\?\? ' }).Count
        status_sha256=(Get-TextHash ([string]::Join([Environment]::NewLine,$status)))
        tracked_diff_output_sha256=(Get-TextHash ([string]::Join([Environment]::NewLine,$trackedDiff)))
        note='Run-time fingerprint; untracked file contents are not included. The selected historical executable may not correspond to this working tree.'
    }
}

try {
    [IO.Directory]::CreateDirectory($runDir) | Out-Null
    Save-Manifest
    $env:PYTHONDONTWRITEBYTECODE = '1'
    [Environment]::SetEnvironmentVariable('FILELANE_P6_LEGACY_READER',$null,'Process')
    $manifest.python = ((& $PythonCommand --version 2>&1) -join ' ')
    if ($LASTEXITCODE -ne 0) { throw 'Unable to run Python.' }
    $versions = (& $PythonCommand -c "import json,importlib.metadata as m; print(json.dumps({x:m.version(x) for x in ('playwright','psutil')}))")
    if ($LASTEXITCODE -ne 0) { throw 'Missing Python dependencies. See docs/archive/performance/CANVAS_PERFORMANCE_TESTING.md.' }
    $manifest.dependencyVersions = $versions | ConvertFrom-Json
    $manifest.sourceStateAtStart = Get-SourceState
    $manifest.sourceBinaryRelation = if ($FixtureOnly) { 'no binary' } elseif ($Build) { 'built by this run from current working tree' } else { 'existing isolated executable; source relation not certified by this run' }

    if ($Build) {
        $realApp = @(Get-Process -Name 'filelane' -ErrorAction SilentlyContinue)
        if ($realApp.Count -gt 0) { throw 'A normal FileLane window is running. Save your work and close it yourself before compiling; this script never kills it.' }
        $env:CARGO_NET_OFFLINE = 'true'
        [Environment]::SetEnvironmentVariable('FILELANE_HYBRID_MIXED',$null,'Process')
        [Environment]::SetEnvironmentVariable('FILELANE_HYBRID_EXPERIMENT',$null,'Process')
        [Environment]::SetEnvironmentVariable('FILELANE_HYBRID',$(if($NativeOnly){'0'}else{$null}),'Process')
        & (Join-Path $PSScriptRoot 'build-canvas-p6.ps1') -Variant $Variant
        if ($LASTEXITCODE -ne 0) { throw "Isolated build failed: exit $LASTEXITCODE" }
        $manifest.sourceStateAfterBuild = Get-SourceState

    }
    if (-not $FixtureOnly) {
        if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
            throw "Isolated executable missing: $exe. Build with -Build or choose an existing isolated -Variant."
        }
        $manifest.sha256 = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    Save-Manifest
    $rows = @()
    $stepNumber = 0
    foreach ($step in $plan) {
        $stepNumber++
        $name = '{0:00}-{1}-{2}-{3}' -f $stepNumber,$step.scenario,($step.sizes -replace ',','-'),($step.modes -replace ',','-')
        $output = Join-Path $runDir "$name.jsonl"
        $evidence = Join-Path $runDir 'screenshots'
        $stepLog = [ordered]@{scenario=$step.scenario;sizes=$step.sizes;modes=$step.modes;repeat=$step.repeat;output="$name.jsonl";status='running'}
        $manifest.steps += $stepLog
        Save-Manifest
        $argv = @((Join-Path $PSScriptRoot 'canvas-p6-hybrid-acceptance.py'),'--variant',$Variant,'--scenario',$step.scenario,'--sizes',$step.sizes,'--modes',$step.modes,'--repeat',[string]$step.repeat,'--duration',$Duration.ToString([Globalization.CultureInfo]::InvariantCulture),'--output',$output)
        if ($FixtureOnly) { $argv += '--fixture-only' }
        elseif (-not $NoScreenshots) { $argv += @('--screenshot','--evidence-dir',$evidence) }
        Write-Host "[$stepNumber/$($plan.Count)] $($step.scenario) $($step.sizes) $($step.modes) x$($step.repeat)"
        & $PythonCommand @argv | ForEach-Object {
            try { $row = $_ | ConvertFrom-Json } catch { Write-Host $_; return }
            if ($row.fixture_only) {
                Write-Host "  Fixture $($row.size) nodes, $($row.model_relations) relations, fingerprint $($row.fixture_sha256)"
            } elseif ($null -ne $row.fps) {
                Write-Host "  $($row.size) $($row.mode): $($row.fps) FPS; native=$($row.coverage.native_nodes), static=$($row.coverage.hybrid_static_count), quiet=$($row.workspace_files_unchanged_while_held), save=$($row.persistence_passed)"
            } else { Write-Host $_ }
        }
        $code = $LASTEXITCODE
        if ($code -ne 0) { $stepLog.status = 'failed'; $stepLog.exitCode = $code; Save-Manifest; throw "Native benchmark failed: $name (exit $code)" }
        $stepLog.status = 'complete'
        $stepRows = @(Get-Content -LiteralPath $output -Encoding UTF8 | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
        $stepLog.rows = $stepRows.Count
        $rows += $stepRows
        Save-Manifest
    }
    if (-not $FixtureOnly) {
        $summary = foreach ($r in $rows) {
            $target = if ($r.size -le 1000) { 59 } elseif ($r.size -le 5000) { 45 } else { 30 }
            $functional = $r.valid_move -and $r.workspace_quiet_before_drag -and $r.workspace_quiet_after_release -and $r.workspace_files_unchanged_while_held -and $r.persistence_passed -and ($r.coverage.minimap_nodes -eq $r.size)
            [pscustomobject][ordered]@{
                run=$r.run;variant=$r.variant;scenario=$r.scenario;size=$r.size;mode=$r.mode;zoom=$r.viewport.zoom
                fps=$r.fps;target_fps=$target;target_met=($r.fps -ge $target);functional_passed=[bool]$functional
                model=$r.coverage.model_nodes;fully_inside=$r.coverage.model_fully_inside;native=$r.coverage.native_nodes;static=$r.coverage.hybrid_static_count;minimap=$r.coverage.minimap_nodes;edges=$r.coverage.edge_dom
                first_move_ms=$r.phase.first_move_ms;frame_p95_ms=$r.frame_p95_ms;frame_max_ms=$r.frame_max_ms;actual_moving_frames=$r.moving_frames;moving_interval_mean_ms=$r.moving_interval_mean_ms;moving_interval_max_ms=$r.moving_interval_max_ms
                pointer_hold_ms=$r.pointer_held_ms;actual_move=$r.valid_move;disk_quiet=$r.workspace_files_unchanged_while_held;persisted=$r.persistence_passed
                fixture_sha256=$r.fixture.fixture_sha256;executable_sha256=$r.executable_sha256
            }
        }
        $summary | Export-Csv -LiteralPath (Join-Path $runDir 'summary.csv') -NoTypeInformation -Encoding UTF8
        $manifest.functionFailures = @($summary | Where-Object { -not $_.functional_passed }).Count
        $manifest.targetMisses = @($summary | Where-Object { -not $_.target_met }).Count
        Write-Host "Complete: $($summary.Count) measurements; functional failures=$($manifest.functionFailures); FPS target misses=$($manifest.targetMisses)"
        if ($manifest.functionFailures -gt 0) { throw 'A real move/save/minimap functional gate failed. Review summary.csv and raw JSONL.' }
    }
    $manifest.status = 'complete'
    $manifest.completedAt = (Get-Date).ToString('o')
    Save-Manifest
    Write-Host "Results: $runDir"
} catch {
    $manifest.status = 'failed'
    $manifest.error = $_.Exception.Message
    if (Test-Path -LiteralPath $runDir) { Save-Manifest }
    throw
} finally {
    foreach ($name in $envNames) { [Environment]::SetEnvironmentVariable($name,$previous[$name],'Process') }
    $gate.Dispose()
}
