#Requires -Version 5.1
# Runs the SAME bun/Tauri/Vite development path as start-dev, but without killing
# any existing FileLane or port listener. Only creates private application data.
[CmdletBinding()]
param([int]$Port = 0, [switch]$NativeOnly)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ($Port -lt 0 -or $Port -gt 65535) { throw 'Invalid local TCP port' }
$probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Port)
try {
    $probe.Start()
    $Port = ([Net.IPEndPoint]$probe.LocalEndpoint).Port
} finally { $probe.Stop() }
$tag = [Guid]::NewGuid().ToString('N')
$privateHome = Join-Path ([IO.Path]::GetTempPath()) ("filelane-dev-isolated-" + $tag)
[IO.Directory]::CreateDirectory($privateHome) | Out-Null
$configPath = Join-Path $privateHome 'tauri.json'
$config = @{
  identifier = "dev.filelane.isolated.$tag"
  productName = "FileLane isolated developer"
  mainBinaryName = "filelane-dev-isolated-$tag"
  build = @{ devUrl = "http://localhost:$Port" }
  app = @{
    appDirectoriesOverride = $privateHome
    windows = @(@{label='main';title='FileLane isolated developer';decorations=$false;width=1280;height=840;minWidth=960;minHeight=640;focus=$false;center=$true;resizable=$true})
  }
}
[IO.File]::WriteAllText($configPath,($config|ConvertTo-Json -Depth 12),[Text.UTF8Encoding]::new($false))
$previous = @{}
foreach($name in @('FILELANE_DEV_PORT','FILELANE_HYBRID','WEBVIEW2_USER_DATA_FOLDER')){
  $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
}
try {
  $env:FILELANE_DEV_PORT = [string]$Port
  $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $privateHome 'webview2'
  if($NativeOnly){$env:FILELANE_HYBRID='0'}
  Push-Location -LiteralPath $root
  try {
    Write-Host "FileLane isolated dev: http://localhost:$Port"
    Write-Host "Private application and profile directory: $privateHome"
    & bun run dev --config $configPath
    exit $LASTEXITCODE
  } finally { Pop-Location }
} finally {
  foreach($name in $previous.Keys){[Environment]::SetEnvironmentVariable($name,$previous[$name],'Process')}
}
