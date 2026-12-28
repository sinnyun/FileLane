param([ValidatePattern("^[a-z0-9-]+$")][string]$Variant = "optimized")
$ErrorActionPreference = "Stop"
$root = Join-Path ([System.IO.Path]::GetTempPath()) "filelane-p6-$Variant"
New-Item -ItemType Directory -Force -Path $root | Out-Null
$config = @{
  identifier = "dev.filelane.p6.$Variant"
  productName = "FileLane P6 $Variant"
  mainBinaryName = "filelane-p6-$Variant"
  app = @{
    appDirectoriesOverride = $root
    windows = @(@{
      label = "main"; title = "FileLane P6 $Variant"; width = 1280; height = 840
      minWidth = 960; minHeight = 640; decorations = $false; focus = $false
      center = $true; resizable = $true
    })
  }
}
$configPath = Join-Path $root "tauri-p6.json"
$config | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 $configPath
& bun run build:app:debug --config $configPath
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Output "Benchmark executable: src-tauri/target/debug/filelane-p6-$Variant.exe"
