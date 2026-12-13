$ErrorActionPreference = 'Stop'
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$MainEnv = Join-Path $ProjectRoot '.env'
$MainExample = Join-Path $ProjectRoot '.env.example'
$SiteBDir = Join-Path $ProjectRoot 'site-b'
$SiteBEnv = Join-Path $SiteBDir '.env'
$SiteBExample = Join-Path $SiteBDir '.env.example'

function New-RandomSecret([int]$Bytes = 48) {
    $buffer = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
    return [Convert]::ToBase64String($buffer).TrimEnd('=').Replace('+','-').Replace('/','_')
}
function Read-EnvValue([string]$Text, [string]$Name) {
    $match = [regex]::Match($Text, '(?m)^' + [regex]::Escape($Name) + '=(.*)$')
    if ($match.Success) { return $match.Groups[1].Value.Trim().Trim('"').Trim("'") }
    return $null
}
function Set-EnvValue([string]$Text, [string]$Name, [string]$Value) {
    $line = $Name + '=' + $Value
    $pattern = '(?m)^' + [regex]::Escape($Name) + '=.*$'
    if ([regex]::IsMatch($Text, $pattern)) { return [regex]::Replace($Text, $pattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $line }) }
    return $Text.TrimEnd() + "`r`n" + $line + "`r`n"
}
function Write-Utf8NoBom([string]$Path, [string]$Text) {
    [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

if (-not (Test-Path $MainEnv)) {
    if (-not (Test-Path $MainExample)) { throw 'Main .env.example is missing.' }
    Copy-Item $MainExample $MainEnv
    Write-Host 'Created the main .env from .env.example. Review your Site A administrator settings before starting.' -ForegroundColor Yellow
} else {
    Write-Host 'Existing main .env found. It will be preserved.' -ForegroundColor Green
}
if (-not (Test-Path $SiteBEnv)) {
    if (-not (Test-Path $SiteBExample)) { throw 'Site B .env.example is missing.' }
    Copy-Item $SiteBExample $SiteBEnv
    Write-Host 'Created site-b\.env from site-b\.env.example.' -ForegroundColor Green
}

$mainEnvText = [System.IO.File]::ReadAllText($MainEnv)
$restoreToken = Read-EnvValue $mainEnvText 'OFFSITE_RESTORE_TOKEN'
$restoreTokenGenerated = $false
if ([string]::IsNullOrWhiteSpace($restoreToken) -or $restoreToken -like 'REPLACE_*') { $restoreToken = New-RandomSecret 48; $restoreTokenGenerated = $true }
$mainEnvText = Set-EnvValue $mainEnvText 'OFFSITE_RESTORE_TOKEN' $restoreToken
Write-Utf8NoBom $MainEnv $mainEnvText

$siteBText = [System.IO.File]::ReadAllText($SiteBEnv)
$token = Read-EnvValue $siteBText 'SITE_B_PEER_TOKEN'
$tokenGenerated = $false
if ([string]::IsNullOrWhiteSpace($token) -or $token -like 'REPLACE_*') { $token = New-RandomSecret 48; $tokenGenerated = $true }
$adminPassword = Read-EnvValue $siteBText 'OFFSITE_ADMIN_PASSWORD'
$passwordGenerated = $false
if ([string]::IsNullOrWhiteSpace($adminPassword) -or $adminPassword -like 'REPLACE_*') { $adminPassword = New-RandomSecret 24; $passwordGenerated = $true }
$siteBText = Set-EnvValue $siteBText 'SITE_B_PEER_TOKEN' $token
$siteBText = Set-EnvValue $siteBText 'OFFSITE_ADMIN_PASSWORD' $adminPassword
$siteBText = Set-EnvValue $siteBText 'SITE_B_ID' 'MOAUM-SITE-B'
$siteBText = Set-EnvValue $siteBText 'SITE_A_RESTORE_TOKEN' $restoreToken
if ($siteBText -notmatch '(?m)^SITE_A_URL=') { $siteBText = Set-EnvValue $siteBText 'SITE_A_URL' 'http://127.0.0.1:3000' }
$siteBText = Set-EnvValue $siteBText 'HOST' '127.0.0.1'
$siteBText = Set-EnvValue $siteBText 'PORT' '3100'
$siteBText = Set-EnvValue $siteBText 'NODE_ENV' 'development'
Write-Utf8NoBom $SiteBEnv $siteBText

Write-Host ''
Write-Host 'MOAUM Site B environment is ready.' -ForegroundColor Green
Write-Host 'Site A .env: preserved (or created from .env.example if it did not exist).' 
Write-Host 'Site B URL: http://127.0.0.1:3100'
Write-Host 'Main MOAUM URL shown inside Site B: http://127.0.0.1:3000'
Write-Host 'Site B ID:  MOAUM-SITE-B'
Write-Host 'Site B administrator email: ' (Read-EnvValue $siteBText 'OFFSITE_ADMIN_EMAIL')
Write-Host 'SITE_B_PEER_TOKEN (copy into Site A Administration > Off-Site connection; treat as a password):' -ForegroundColor Cyan
Write-Host $token
if ($restoreTokenGenerated) { Write-Host 'Generated a separate Site A <-> Site B health-channel token and stored it in both environment files.' -ForegroundColor Green }
if ($passwordGenerated) { Write-Host 'NEW SITE B ADMIN PASSWORD (store securely):' -ForegroundColor Cyan; Write-Host $adminPassword }
else { Write-Host 'Existing Site B administrator password retained in site-b\.env.' -ForegroundColor Yellow }
Write-Host ''
Write-Host 'Start Site B in one PowerShell window: cd .\site-b; npm start'
Write-Host 'Start Site A in another PowerShell window: npm start'
Write-Host 'Then connect Site A to Site B and select Replicate now.'
