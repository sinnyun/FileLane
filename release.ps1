[CmdletBinding()]
param(
    [string]$Version,
    [switch]$Local,
    [switch]$CI,
    [string]$KeyPath,
    [switch]$Retry,
    [switch]$Plan,
    [ValidateRange(1, 1440)][int]$TimeoutMinutes = 90
)
$ErrorActionPreference = 'Stop'
if ($Local -and $CI) {
    throw 'Cannot specify both -Local and -CI.'
}
$env:PYTHONIOENCODING = 'utf-8'
$entry = Join-Path $PSScriptRoot 'scripts\release\release.py'
$python = Get-Command python -ErrorAction SilentlyContinue
$launcherArgs = @()
if (-not $python) {
    $python = Get-Command py -ErrorAction Stop
    $launcherArgs = @('-3')
}
$scriptArgs = @('--timeout-minutes', [string]$TimeoutMinutes)
if ($Version) { $scriptArgs += '--version', $Version }
if (-not $CI) { $scriptArgs += '--local' }
if ($KeyPath) { $scriptArgs += '--key-path', $KeyPath }
if ($Retry) { $scriptArgs += '--retry' }
if ($Plan) { $scriptArgs += '--plan' }
& $python.Source @launcherArgs -u $entry @scriptArgs
exit $LASTEXITCODE
