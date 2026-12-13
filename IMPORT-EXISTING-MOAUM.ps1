param(
  [string]$SiteAPath = '',
  [string]$SiteBPath = ''
)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path $PSScriptRoot).Path
$SiteBTarget = Join-Path $Root 'site-b'
if ([string]::IsNullOrWhiteSpace($SiteAPath)) {
  $candidate = Join-Path $env:USERPROFILE 'Downloads\MOAUM-v3.5.0-OFFSITE-RECOVERY-UPGRADE\MOAUM-v3.5.0-OFFSITE-RECOVERY-UPGRADE'
  if (Test-Path (Join-Path $candidate 'server.js')) { $SiteAPath = $candidate }
  else { $SiteAPath = Read-Host 'Enter the full path to your existing MOAUM Site A application folder' }
}
if ([string]::IsNullOrWhiteSpace($SiteBPath)) {
  $candidate = Join-Path $env:USERPROFILE 'Downloads\MOAUM-SITE-B-RECOVERY-VAULT-v1.0.0\MOAUM-SITE-B'
  if (Test-Path (Join-Path $candidate 'server.js')) { $SiteBPath = $candidate }
  else { $SiteBPath = Read-Host 'Enter the full path to your existing standalone MOAUM-SITE-B folder' }
}
$SiteA = (Resolve-Path $SiteAPath).Path
$SiteB = (Resolve-Path $SiteBPath).Path
foreach ($pair in @(@{Path=$SiteA;Name='Site A'},@{Path=$SiteB;Name='Site B'})) {
  if (!(Test-Path (Join-Path $pair.Path 'server.js'))) { throw "$($pair.Name) source is invalid: server.js is missing from $($pair.Path)" }
  if (!(Test-Path (Join-Path $pair.Path '.env'))) { throw "$($pair.Name) source .env is missing from $($pair.Path)" }
}
function Get-EnvValue([string]$Text,[string]$Name) {
  $m = [regex]::Match($Text,'(?m)^'+[regex]::Escape($Name)+'=(.*)$')
  if ($m.Success) { return $m.Groups[1].Value.Trim().Trim('"').Trim("'") }
  return $null
}
function Set-EnvValue([string]$Text,[string]$Name,[string]$Value) {
  $line = $Name + '=' + $Value
  $pattern = '(?m)^' + [regex]::Escape($Name) + '=.*$'
  if ([regex]::IsMatch($Text,$pattern)) { return [regex]::Replace($Text,$pattern,[System.Text.RegularExpressions.MatchEvaluator]{param($m)$line}) }
  return $Text.TrimEnd() + "`r`n" + $line + "`r`n"
}
function Resolve-ConfiguredPath([string]$Base,[string]$Value,[string]$Default) {
  if ([string]::IsNullOrWhiteSpace($Value)) { $Value = $Default }
  if ([System.IO.Path]::IsPathRooted($Value)) { return [System.IO.Path]::GetFullPath($Value) }
  return [System.IO.Path]::GetFullPath((Join-Path $Base $Value))
}
function Test-PathInside([string]$Candidate,[string]$Parent) {
  $prefix = $Parent.TrimEnd('\','/') + [System.IO.Path]::DirectorySeparatorChar
  return $Candidate.Equals($Parent,[System.StringComparison]::OrdinalIgnoreCase) -or $Candidate.StartsWith($prefix,[System.StringComparison]::OrdinalIgnoreCase)
}
function Copy-ExternalDirectory([string]$Source,[string]$Destination,[string]$Label) {
  if (!(Test-Path $Source)) { throw "$Label directory does not exist at $Source; migration stopped to protect your data." }
  if (Test-Path $Destination) {
    $item = Get-ChildItem $Destination -Force -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($item) { throw "$Label destination is not empty at $Destination. No source files have been overwritten." }
    Remove-Item $Destination -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path (Split-Path $Destination -Parent) | Out-Null
  Copy-Item $Source $Destination -Recurse -Force
}
$SiteAEnvText = [System.IO.File]::ReadAllText((Join-Path $SiteA '.env'))
$SiteBEnvText = [System.IO.File]::ReadAllText((Join-Path $SiteB '.env'))
$SiteADataSource = Resolve-ConfiguredPath $SiteA (Get-EnvValue $SiteAEnvText 'DATA_DIR') 'data'
$SiteBDataSetting = Get-EnvValue $SiteBEnvText 'SITE_B_DATA_DIR'
$SiteBDataSource = Resolve-ConfiguredPath $SiteB $SiteBDataSetting 'data'
$SiteADataTarget = Join-Path $Root 'data'
$SiteBDataTarget = Join-Path $SiteBTarget 'data'
# Validate both destination stores before changing either environment file.
if (!(Test-Path $SiteADataSource)) { throw "Site A data directory was not found at $SiteADataSource. Migration stopped." }
if (!(Test-Path $SiteBDataSource)) { throw "Site B data directory was not found at $SiteBDataSource. Migration stopped." }
foreach ($target in @($SiteADataTarget,$SiteBDataTarget)) {
  if (Test-Path $target) {
    $item = Get-ChildItem $target -Force -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($item) { throw "Target data directory is not empty: $target. No files were changed. Do not overwrite an existing data store." }
  }
}
Write-Host 'STOP both old applications before continuing (Ctrl+C in their existing PowerShell windows).' -ForegroundColor Yellow
Write-Host "Site A source: $SiteA" -ForegroundColor Gray
Write-Host "Site B source: $SiteB" -ForegroundColor Gray
$confirm = Read-Host 'Type IMPORT to copy both existing installations, credentials, keys and data into this unified package'
if ($confirm -ne 'IMPORT') { throw 'Import cancelled; no files were changed.' }
# Copy Site A data tree, including the database, backup repositories, restore data and encrypted peer credential/key files.
Copy-ExternalDirectory $SiteADataSource $SiteADataTarget 'Site A data'
# Rebase custom Site A repository paths into the unified data directory; copy external repositories when configured.
$pathMappings = @(
  @{Name='BACKUP_DIR';Relative='backups/primary';Target=(Join-Path $SiteADataTarget 'backups/primary')},
  @{Name='OFFSITE_BACKUP_DIR';Relative='backups/offsite';Target=(Join-Path $SiteADataTarget 'backups/offsite')},
  @{Name='RESTORE_DIR';Relative='restores';Target=(Join-Path $SiteADataTarget 'restores')}
)
foreach ($mapping in $pathMappings) {
  $configured = Get-EnvValue $SiteAEnvText $mapping.Name
  if ([string]::IsNullOrWhiteSpace($configured)) {
    $sourcePath = Join-Path $SiteADataSource $mapping.Relative
    $targetPath = $mapping.Target
  } else {
    $sourcePath = Resolve-ConfiguredPath $SiteA $configured $mapping.Relative
    if (Test-PathInside $sourcePath $SiteADataSource) {
      $relativeInsideData = $sourcePath.Substring($SiteADataSource.TrimEnd('\','/').Length).TrimStart('\','/')
      $targetPath = Join-Path $SiteADataTarget $relativeInsideData
    } else {
      $targetPath = Join-Path $SiteADataTarget ('imported-external/' + $mapping.Name)
      Copy-ExternalDirectory $sourcePath $targetPath $mapping.Name
    }
  }
  $relative = $targetPath.Substring($Root.Length).TrimStart('\','/').Replace('\','/')
  $SiteAEnvText = Set-EnvValue $SiteAEnvText $mapping.Name $relative
}
$SiteAEnvText = Set-EnvValue $SiteAEnvText 'DATA_DIR' 'data'
$SiteAEnvText = Set-EnvValue $SiteAEnvText 'PORT' '3000'
$SiteAEnvText = Set-EnvValue $SiteAEnvText 'HOST' '127.0.0.1'
# Copy Site B's separate vault data and preserve its .env, token, encryption key and independent admin registry.
Copy-ExternalDirectory $SiteBDataSource $SiteBDataTarget 'Site B vault data'
$SiteBEnvText = Set-EnvValue $SiteBEnvText 'SITE_B_DATA_DIR' './data'
$SiteBEnvText = Set-EnvValue $SiteBEnvText 'SITE_A_URL' 'http://127.0.0.1:3000'
$SiteBEnvText = Set-EnvValue $SiteBEnvText 'SITE_B_ID' 'MOAUM-SITE-B'
$SiteBEnvText = Set-EnvValue $SiteBEnvText 'HOST' '127.0.0.1'
$SiteBEnvText = Set-EnvValue $SiteBEnvText 'PORT' '3100'
$SiteBEnvText = Set-EnvValue $SiteBEnvText 'NODE_ENV' 'development'
# Back up any generated target environment files before replacing them with the source environments.
$SiteAEnvTarget = Join-Path $Root '.env'
$SiteBEnvTarget = Join-Path $SiteBTarget '.env'
foreach ($envPath in @($SiteAEnvTarget,$SiteBEnvTarget)) {
  if (Test-Path $envPath) { Copy-Item $envPath ($envPath + '.pre-import-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.bak') -Force }
}
[System.IO.File]::WriteAllText($SiteAEnvTarget,$SiteAEnvText,(New-Object System.Text.UTF8Encoding($false)))
[System.IO.File]::WriteAllText($SiteBEnvTarget,$SiteBEnvText,(New-Object System.Text.UTF8Encoding($false)))
Write-Host ''
Write-Host 'Both installations have been consolidated.' -ForegroundColor Green
Write-Host 'Site A database/configuration and Site B vault state/keys/admin registry were copied.' -ForegroundColor Cyan
Write-Host 'The two original source folders were not deleted or modified.' -ForegroundColor Gray
Write-Host 'Next run .\SETUP-MOAUM.ps1, then .\START-MOAUM.ps1.' -ForegroundColor Cyan
