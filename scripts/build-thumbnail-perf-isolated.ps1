# Reproducible private Windows release binary; does not write to normal target, config or installer.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9]+$')][string]$Label,
      [Parameter(Mandatory=$true)][string]$RunDir,
      [string]$Revision="HEAD")
$ErrorActionPreference="Stop"
$repo=(Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tmp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$d=[IO.Path]::GetFullPath($RunDir).TrimEnd('\')
if ((Split-Path -Parent $d) -ne $tmp -or (Split-Path -Leaf $d) -notmatch '^filelane-thumb-perf-[A-Za-z0-9-]+$') {
    throw "RunDir must be a direct TEMP child named filelane-thumb-perf-<id>."
}
$sha=(& git -C $repo rev-parse --verify "$Revision^{commit}").Trim()
if($LASTEXITCODE -or $sha -notmatch '^[0-9a-f]{40}$'){throw 'Unknown commit'}
$work=Join-Path $d ("source-"+$Label)
$exe=Join-Path $d ($Label+".exe")
if ((Test-Path -LiteralPath $work) -or (Test-Path -LiteralPath $exe)) {throw 'Use a new Label; the source and binary must not exist.'}
[void](New-Item -ItemType Directory -Path $work -Force)
foreach($p in @($d,$work)){
    if ((Get-Item -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw "Refusing a reparse-point destination"}
}
$config=Join-Path $d 'override.json';$app=Join-Path $d 'app'
$override=@{identifier='dev.filelane.thumbnail-benchmark';app=@{appDirectoriesOverride=$app}}|ConvertTo-Json -Depth 4
$override|Set-Content -Encoding UTF8 -LiteralPath $config
$zip=Join-Path $d ($Label+'.zip')
$tracked=@(& git -C $repo ls-tree --name-only $sha)
$inputs=@('src','src-tauri','vite.config.ts','package.json','tsconfig.json','tsconfig.app.json','tsconfig.node.json','rust-toolchain.toml','bun.lock','index.html','public') | Where-Object {$_ -in $tracked}
$inputs+=@('scripts/hybrid-experiment-vite.ts')
& git -C $repo archive --format=zip -o $zip $sha -- $inputs
if($LASTEXITCODE){throw 'Snapshot export failed'}
Expand-Archive -LiteralPath $zip -DestinationPath $work
# Reuse only already installed JS dependencies. Abort for a different lockfile.
$modules=Join-Path $repo 'node_modules'
if (!(Test-Path -LiteralPath $modules)){throw 'Install matching repository JS dependencies first.'}
if ((Test-Path "$work\bun.lock") -and ((Get-FileHash "$work\bun.lock").Hash -ne (Get-FileHash "$repo\bun.lock").Hash)){throw 'Use a checkout with the matching bun.lock.'}
[void](New-Item -ItemType Junction -Path (Join-Path $work 'node_modules') -Target $modules)
Push-Location $work
try {
    & node "$modules\vite\bin\vite.js" build
    if($LASTEXITCODE){throw 'Vite failed'}
    $env:TAURI_CONFIG=$override
    $env:CARGO_TARGET_DIR=Join-Path $d 'target'
    $env:CARGO_BUILD_BUILD_DIR=$env:CARGO_TARGET_DIR
    $env:CARGO_NET_OFFLINE='true'
    & cargo build --manifest-path src-tauri/Cargo.toml --release --offline --features custom-protocol
    if($LASTEXITCODE){throw 'Cargo failed'}
    Copy-Item -LiteralPath "$env:CARGO_TARGET_DIR\release\filelane.exe" -Destination $exe
    [PSCustomObject]@{Commit=$sha;Exe=$exe;SHA256=(Get-FileHash -LiteralPath $exe).Hash}
} finally {Pop-Location}
