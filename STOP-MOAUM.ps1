$ErrorActionPreference = 'Continue'
$Root = (Resolve-Path $PSScriptRoot).Path
$PidFile = Join-Path $Root '.runtime\processes.json'
if (!(Test-Path $PidFile)) { Write-Host 'No unified MOAUM process record was found.' -ForegroundColor Yellow; exit 0 }
try { $pids = Get-Content $PidFile -Raw | ConvertFrom-Json } catch { throw 'The process record is unreadable; stop the node processes manually after checking their command lines.' }
foreach ($id in @($pids.siteA,$pids.siteB)) {
  if (!$id) { continue }
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
  if ($proc -and $proc.Name -match '^node(\.exe)?$' -and $proc.CommandLine -match 'server\.js') {
    Stop-Process -Id ([int]$id) -Force -ErrorAction SilentlyContinue
    Write-Host "Stopped MOAUM Node process $id" -ForegroundColor Green
  } else { Write-Host "Process $id is no longer running or no longer matches a Node server; left untouched." -ForegroundColor Gray }
}
Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
Write-Host 'MOAUM unified services stopped.' -ForegroundColor Cyan
