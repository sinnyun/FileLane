[CmdletBinding()]
param(
    [switch]$Install,
    [ValidateRange(1024,65535)][int]$Port = 1235,
    [ValidateRange(1,32)][int]$Threads = 6,
    [ValidateRange(-1,99)][int]$GpuLayers = -1,
    [ValidateRange(1,4)][int]$Parallel = 1
)
$ErrorActionPreference = 'Stop'
$AutoGpu = $GpuLayers -eq -1
if ($AutoGpu) {
    $GpuLayers = 0
    if (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue) {
        try {
            $Free = @(nvidia-smi.exe --query-gpu=memory.free --format=csv,noheader,nounits)
            if ($LASTEXITCODE -eq 0 -and $Free.Count -eq 1 -and [int]$Free[0] -ge 1400) {
                $GpuLayers = 99
            }
        } catch { Write-Warning 'GPU memory probe failed; using CPU.' }
    }
}
$Root = Join-Path $env:LOCALAPPDATA 'FileLane\ai-image-embedding\embeddinggemma-2-q8'
$Alias = 'embeddinggemma-2-q8-local'
$Revision = '6ea3e3a309d12a4779cfda98b8c19800d2d5da71'
$Release = 'b13865'
$Assets = @(
    @{Name='llama-b13865-bin-win-vulkan-x64.zip'; URL="https://github.com/ggml-org/llama.cpp/releases/download/$Release/llama-b13865-bin-win-vulkan-x64.zip"; SHA='de6308c8e95f087e4cd9189b1e26eb731738677f6e312f9fbd008eed10121305'},
    @{Name='embeddinggemma-2-Q8_0.gguf'; URL="https://huggingface.co/ggml-org/embeddinggemma-2-GGUF/resolve/$Revision/embeddinggemma-2-Q8_0.gguf"; SHA='2188ac1deca4b77dffefd603c2776a9d76d9d74ec01841392982ebb840b09135'},
    @{Name='mmproj-embeddinggemma-2-Q8_0.gguf'; URL="https://huggingface.co/ggml-org/embeddinggemma-2-GGUF/resolve/$Revision/mmproj-embeddinggemma-2-Q8_0.gguf"; SHA='0531309472a6bc6f4b146c3736eee7795ec9db1903c25490d3c937490cef6dd8'}
)
function Assert-Asset($Path,$Hash) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Missing pinned asset: $Path. Run with -Install first." }
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ine $Hash) { throw "SHA256 mismatch: $Path. Do not execute or load this file." }
}
function Download-Asset($Asset) {
    $Path = Join-Path $Root $Asset.Name
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) {
        if (!$Install) { throw "Missing $($Asset.Name). Run this script with -Install." }
        $Part = "$Path.part"
        Write-Host "Downloading $($Asset.Name) from pinned official release..."
        & curl.exe --fail --location --silent --show-error --retry 2 --connect-timeout 30 --continue-at - --output $Part $Asset.URL
        if ($LASTEXITCODE -ne 0) { throw "Download interrupted: $($Asset.Name); .part is retained for resume." }
        Assert-Asset $Part $Asset.SHA
        Move-Item -LiteralPath $Part -Destination $Path
    }
    Assert-Asset $Path $Asset.SHA
}
Add-Type -AssemblyName System.Net.Http
$KeyFile = Join-Path $Root 'api-key.txt'
function Get-ModelIds([switch]$Anonymous) {
    try {
        # A loopback request never needs a system proxy.
        $c = [System.Net.Http.HttpClientHandler]::new()
        $c.UseProxy = $false
        $h = [System.Net.Http.HttpClient]::new($c)
        try {
            $h.Timeout = [TimeSpan]::FromSeconds(2)
            if (!$Anonymous -and (Test-Path -LiteralPath $KeyFile)) {
                $h.DefaultRequestHeaders.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer',(Get-Content -LiteralPath $KeyFile -Raw).Trim())
            }
            $r = $h.GetAsync("http://127.0.0.1:$Port/v1/models").GetAwaiter().GetResult()
            if (!$r.IsSuccessStatusCode) { return @() }
            return @(($r.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json).data.id)
        } finally { $h.Dispose(); $c.Dispose() }
    } catch { return @() }
}
if ($Install) { New-Item -ItemType Directory -Path $Root -Force | Out-Null }
foreach ($a in $Assets) { Download-Asset $a }
if (!(Test-Path -LiteralPath $KeyFile)) {
    $Bytes = [byte[]]::new(32)
    $Rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $Rng.GetBytes($Bytes) } finally { $Rng.Dispose() }
    $NewKey = ([BitConverter]::ToString($Bytes)).Replace('-','').ToLowerInvariant()
    [IO.File]::WriteAllText($KeyFile, $NewKey + [Environment]::NewLine, [Text.Encoding]::ASCII)
}
if ((Get-Content -LiteralPath $KeyFile -Raw).Trim() -notmatch '^[0-9a-f]{64}$') { throw 'Invalid service key file; refusing to start without authentication.' }
$Zip = Join-Path $Root $Assets[0].Name
$Runtime = Join-Path $Root "runtime-$Release"
if (!(Test-Path -LiteralPath $Runtime -PathType Container)) {
    if (!$Install) { throw 'Missing extracted runtime. Run with -Install.' }
    Expand-Archive -LiteralPath $Zip -DestinationPath $Runtime
}
# Revalidate every executable and DLL against the previously SHA-verified official ZIP.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Archive = [System.IO.Compression.ZipFile]::OpenRead($Zip)
try {
    $Base = [System.IO.Path]::GetFullPath($Runtime).TrimEnd('\') + '\'
    foreach ($Entry in $Archive.Entries) {
        if ($Entry.FullName -notmatch '\.(exe|dll)$') { continue }
        $Disk = [IO.Path]::GetFullPath((Join-Path $Runtime $Entry.FullName))
        if (!$Disk.StartsWith($Base,[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe archive entry.' }
        $Stream = $Entry.Open()
        $Hasher = [Security.Cryptography.SHA256]::Create()
        try { $Expected = [BitConverter]::ToString($Hasher.ComputeHash($Stream)).Replace('-','') }
        finally { $Hasher.Dispose(); $Stream.Dispose() }
        Assert-Asset $Disk $Expected
    }
} finally { $Archive.Dispose() }
$Servers = @(Get-ChildItem -LiteralPath $Runtime -Filter 'llama-server.exe' -File -Recurse)
if ($Servers.Count -ne 1) { throw 'Expected one pinned llama-server executable.' }
$Exe = $Servers[0].FullName
if ($Alias -in @(Get-ModelIds)) {
    if ($Alias -in @(Get-ModelIds -Anonymous)) { throw 'The current model server lacks authentication. Stop that owned service and restart with the pinned script.' }
    $Owner = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
    if ($Owner.Count -eq 1) {
        $Process = Get-Process -Id $Owner[0].OwningProcess -ErrorAction Stop
        if ($Process.Path -ne $Exe) { throw "Expected pinned server PID/path, found a different process at port $Port." }
    } else { throw "Cannot validate current server ownership for port $Port." }
    Write-Host "$Alias already running at http://127.0.0.1:$Port/v1"
    return
}
if (@([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -eq $Port).Count) {
    throw "Port $Port is in use by another service. Choose an unused -Port; do not stop unrelated processes."
}
$Model = Join-Path $Root $Assets[1].Name
$Proj = Join-Path $Root $Assets[2].Name
$Arg = @('--model', ('"' + $Model + '"'), '--mmproj', ('"' + $Proj + '"'), '--embedding', '--host','127.0.0.1','--port',"$Port",'--alias',$Alias,'--ctx-size',"$(4096 * $Parallel)",'--parallel',"$Parallel",'--threads',"$Threads",'--n-gpu-layers',"$GpuLayers",'--api-key-file',('"' + $KeyFile + '"'),'--no-webui','--cors-origins',"http://127.0.0.1:$Port",'--no-cors-credentials')
if ($GpuLayers -eq 0) { $Arg += '--no-mmproj-offload' }
$Out = Join-Path $Root 'server.stdout.log'
$Err = Join-Path $Root 'server.stderr.log'
$Server = Start-Process -FilePath $Exe -WorkingDirectory $Servers[0].DirectoryName -ArgumentList $Arg -WindowStyle Hidden -RedirectStandardOutput $Out -RedirectStandardError $Err -PassThru
for ($i=0; $i -lt 90; $i++) {
    if ($Server.HasExited) {
        if ($AutoGpu -and $GpuLayers -gt 0) {
            Write-Warning 'GPU service exited during startup. Retrying once on CPU.'
            & $PSCommandPath -Port $Port -Threads $Threads -Parallel $Parallel -GpuLayers 0
            return
        }
        throw "Pinned model service exited ($($Server.ExitCode)). See $Err."
    }
    if ($Alias -in @(Get-ModelIds)) {
        if ($Alias -in @(Get-ModelIds -Anonymous)) { throw 'Server did not enforce authentication; refusing to treat as ready.' }
        $Server.Id | Set-Content -LiteralPath (Join-Path $Root 'server.pid') -Encoding ascii
        Write-Host "$Alias running (PID $($Server.Id)) at http://127.0.0.1:$Port/v1"
        return
    }
    Start-Sleep -Seconds 1
}
throw "Pinned model service did not become ready within 90 checks. See $Err."
