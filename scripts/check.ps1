#requires -Version 7.0
[CmdletBinding()]
param([switch]$Quick, [string]$Rg, [switch]$Gateway, [switch]$Web)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = Split-Path $PSScriptRoot
$python = Join-Path $root '.venv/Scripts/python.exe'
$tag = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$tempParent = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$scratch = Join-Path $tempParent "puffin-check-$tag"
$logDir = Join-Path $root "tmp/check-$tag"
$results = [Collections.Generic.List[object]]::new()

function Invoke-Logged([string]$Name, [string]$Program, [string[]]$Arguments) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $log = Join-Path $logDir "$Name.log"
    & $Program @Arguments *> $log
    $code = $LASTEXITCODE
    $results.Add([pscustomobject]@{ Check = $Name; Exit = $code; Seconds = [math]::Round($timer.Elapsed.TotalSeconds, 2); Log = $log })
    Get-Content -LiteralPath $log -Tail 2
    if ($code) { throw "$Name failed ($code), see $log" }
}

# Restore both present and absent variables when invoked from an interactive pwsh.
# Model settings and credentials belong to the caller, not to offline test processes.
$offlineVars = @(Get-ChildItem Env: | Where-Object Name -match '(^((PUFFIN_)?(OPENAI|ANTHROPIC|DEEPSEEK|OLLAMA)_|PUFFIN_PROVIDER$|PUFFIN_GITHUB_(CLIENT_ID|API|OAUTH_URL)$)|(_API_KEY|_TOKEN|_SECRET|_PASSWORD)$)' | ForEach-Object Name)
$vars = @('Path','PUFFIN_HOME','PUFFIN_TEST_RG','PUFFIN_PYTHON','LC_ALL','PYTHONUTF8') + $offlineVars + @(
    Get-ChildItem Env: | Where-Object Name -match '^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$' | ForEach-Object Name
)
$saved = @{}
foreach ($key in $vars) { $saved[$key] = [Environment]::GetEnvironmentVariable($key) }
$created = $false
$ok = $false
Push-Location -LiteralPath $root
try {
    foreach ($key in $offlineVars) { Remove-Item -LiteralPath "Env:$key" }
    Remove-Item -LiteralPath 'Env:PYTHONUTF8' -ErrorAction SilentlyContinue
    foreach ($key in $vars -like 'GIT_CONFIG_*') { Remove-Item -LiteralPath "Env:$key" }
    $env:LC_ALL = 'C'
    $answer = git -C $tempParent rev-parse --git-dir 2>&1
    if ($LASTEXITCODE -eq 0 -or "$answer" -notmatch 'not a git repository') { throw "Unsafe temp parent: $tempParent ($answer)" }
    if (-not $Rg) { $Rg = $env:PUFFIN_TEST_RG }
    if (-not $Rg) {
        $vscode = Join-Path $env:LOCALAPPDATA 'Programs/Microsoft VS Code'
        $Rg = Get-ChildItem -Path "$vscode/*/resources/app/node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/win32-x64/rg.exe" -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
    }
    if (-not $Rg -or -not [IO.File]::Exists($Rg)) { throw 'Pass -Rg with the path to rg.exe' }
    $env:PUFFIN_TEST_RG = (Resolve-Path -LiteralPath $Rg).Path
    $env:Path = ($env:Path.Split(';') | Where-Object { $_ -and -not [IO.File]::Exists([IO.Path]::Combine($_,'rg.exe')) }) -join ';'
    if (Get-Command rg -CommandType Application -ErrorAction SilentlyContinue) { throw 'rg remains on PATH' }
    New-Item -ItemType Directory -Path $scratch | Out-Null
    $created = $true
    New-Item -ItemType Directory -Path $logDir | Out-Null
    $env:PUFFIN_HOME = Join-Path $scratch 'home'
    $env:PUFFIN_PYTHON = $python
    $common = @('-m','pytest','-q','-p','no:cacheprovider','-rfs','--durations=20')
    $selector = if ($Quick) { @('-m','not slow') } else { @() }
    $ruff = Join-Path $root '.venv/Scripts/ruff.exe'
    if ([IO.File]::Exists($ruff)) { Invoke-Logged 'python-lint' $ruff @('check','.') }
    Invoke-Logged 'pytest-rg' $python ($common + @('--basetemp', (Join-Path $scratch 'with-rg')) + $selector)
    Remove-Item Env:PUFFIN_TEST_RG
    Invoke-Logged 'tools-without-rg' $python ($common + @('--basetemp', (Join-Path $scratch 'without-rg'), 'tests/test_tools.py'))
    if ($Gateway) {
        foreach ($step in @('build','test','lint')) { Invoke-Logged "gateway-$step" 'npm.cmd' @('--prefix','gateway','run',$step) }
    }
    if ($Web) {
        foreach ($step in @('build','lint')) { Invoke-Logged "web-$step" 'npm.cmd' @('--prefix','web','run',$step) }
    }
    $ok = $true
} catch { [Console]::Error.WriteLine($_.Exception.Message) }
finally {
    foreach ($key in $vars) { [Environment]::SetEnvironmentVariable($key,$saved[$key]) }
    Pop-Location
    $results | Format-Table -AutoSize -Wrap
    if ($created -and $ok) {
        $resolved = (Resolve-Path -LiteralPath $scratch).Path
        $item = Get-Item -LiteralPath $resolved
        if ($resolved -ne $scratch -or $item.Parent.FullName -ne $tempParent.TrimEnd('\','/') -or $item.Name -ne "puffin-check-$tag" -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw "Unsafe cleanup path: $resolved" }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    } elseif ($created) { Write-Host "Preserved temp directory: $scratch" }
}
if (-not $ok) { exit 1 }
