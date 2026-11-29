#requires -Version 7.0
[CmdletBinding()]
param([switch]$Rebuild)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
Push-Location -LiteralPath $root
try {
    if ($Rebuild -or -not (Test-Path 'gateway/dist/main.js')) {
        npm --prefix gateway run build
    }
    if ($Rebuild -or -not (Test-Path 'web/dist/index.html')) {
        $env:VITE_GATEWAY = 'real'
        npm --prefix web run build
    }
    if (-not (Test-Path 'desktop/node_modules/electron')) {
        npm --prefix desktop install
    }
    npm --prefix desktop start
} finally {
    Pop-Location
}
