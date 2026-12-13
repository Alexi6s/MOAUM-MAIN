$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path $PSScriptRoot).Path
$SiteB = Join-Path $Root 'site-b'
$Runtime = Join-Path $Root '.runtime'
$Logs = Join-Path $Root 'logs'
$PidFile = Join-Path $Runtime 'processes.json'
$node = (Get-Command node.exe -ErrorAction Stop).Source
if (!(Test-Path (Join-Path $Root '.env'))) { throw 'Site A .env is missing. Run .\SETUP-MOAUM.ps1 first.' }
if (!(Test-Path (Join-Path $SiteB '.env'))) { throw 'Site B .env is missing. Run .\SETUP-MOAUM.ps1 first.' }
if (!(Test-Path (Join-Path $Root 'server.js')) -or !(Test-Path (Join-Path $SiteB 'server.js'))) { throw 'The unified package is incomplete: one or both server.js files are missing.' }
$major = [int]((& node --version).Trim().TrimStart('v').Split('.')[0])
if ($major -lt 20) { throw 'Node.js 20 or later is required.' }
New-Item -ItemType Directory -Force -Path $Runtime,$Logs | Out-Null
function Test-Port([int]$Port) {
  $client = [System.Net.Sockets.TcpClient]::new()
  try { $task = $client.ConnectAsync('127.0.0.1',$Port); if ($task.Wait(250)) { return $client.Connected }; return $false }
  catch { return $false }
  finally { $client.Dispose() }
}
if (Test-Port 3000) { throw 'Port 3000 is already in use. Stop the existing Site A process before starting the unified package.' }
if (Test-Port 3100) { throw 'Port 3100 is already in use. Stop the existing Site B process before starting the unified package.' }
$started = @()
function Start-MoaumService([string]$Name,[string]$Directory,[int]$Port) {
  $stdout = Join-Path $Logs "$Name.log"
  $stderr = Join-Path $Logs "$Name-error.log"
  $proc = Start-Process -FilePath $node -ArgumentList @('server.js') -WorkingDirectory $Directory -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
  for ($i=0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    if ($proc.HasExited) { throw "$Name stopped during startup. Review $stderr and $stdout." }
    if (Test-Port $Port) { return $proc }
  }
  Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  throw "$Name did not become available on port $Port within 30 seconds. Review $stderr and $stdout."
}
try {
  Write-Host 'Starting Site B recovery vault...' -ForegroundColor Cyan
  $b = Start-MoaumService 'site-b' $SiteB 3100; $started += $b
  Write-Host 'Site B is online at http://127.0.0.1:3100' -ForegroundColor Green
  Write-Host 'Starting primary MOAUM Site A...' -ForegroundColor Cyan
  $a = Start-MoaumService 'site-a' $Root 3000; $started += $a
  Write-Host 'Site A is online at http://127.0.0.1:3000' -ForegroundColor Green
  @{ siteA=$a.Id; siteB=$b.Id; startedAt=(Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -Encoding UTF8 $PidFile
  Write-Host ''
  Write-Host 'Both MOAUM services are running.' -ForegroundColor Green
  Write-Host 'Logs: .\logs\site-a.log, .\logs\site-b.log and matching *-error.log files.' -ForegroundColor Gray
  Start-Process 'http://127.0.0.1:3000'
  Start-Process 'http://127.0.0.1:3100'
  Write-Host 'Both dashboards have been opened. Use the Open Main MOAUM link inside Site B to return to Site A.' -ForegroundColor Cyan
} catch {
  foreach ($p in $started) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  throw
}
