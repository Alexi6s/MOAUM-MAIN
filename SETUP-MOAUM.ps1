$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path $PSScriptRoot).Path
Write-Host ''
Write-Host 'MOAUM UNIFIED OFF-SITE SETUP' -ForegroundColor Cyan
Write-Host 'Preparing Site A and Site B configuration in one distribution.' -ForegroundColor Gray
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { throw 'Node.js is not installed or node.exe is not on PATH. Install Node.js 20 or later, then reopen PowerShell.' }
$version = (& node --version).Trim()
if ([int]($version.TrimStart('v').Split('.')[0]) -lt 20) { throw "Node.js 20 or later is required. Detected $version" }
& (Join-Path $Root 'scripts\setup-offsite.ps1')
if ($LASTEXITCODE -ne 0) { throw 'Site A / Site B configuration setup failed.' }
Write-Host ''
Write-Host 'Unified setup completed.' -ForegroundColor Green
Write-Host 'Next: run .\START-MOAUM.ps1 to start both services and open both dashboards.' -ForegroundColor Cyan
Write-Host 'Site A and Site B keep separate administrator accounts and separate data stores by design.' -ForegroundColor Yellow
