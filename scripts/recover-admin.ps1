$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

Write-Host 'MOAUM local administrator password recovery' -ForegroundColor Cyan
Write-Host 'This changes only the selected administrator password and related session/lock fields.'
Write-Host 'It creates a pre-recovery database backup and appends a tamper-evident audit event.'

$lockFile = Join-Path (Get-Location) 'data\.lock'
if (Test-Path -LiteralPath $lockFile) {
    $rawPid = (Get-Content -LiteralPath $lockFile -Raw).Trim()
    $lockPid = 0
    if ([int]::TryParse($rawPid, [ref]$lockPid) -and $lockPid -gt 0) {
        $proc = Get-Process -Id $lockPid -ErrorAction SilentlyContinue
        if ($proc) {
            throw "MOAUM may still be running (lock PID $lockPid). Stop the server with Ctrl+C, then rerun this script. No database changes were made."
        }
    }
    Remove-Item -LiteralPath $lockFile -Force
}

$email = Read-Host 'Administrator email' 
if ([string]::IsNullOrWhiteSpace($email)) { throw 'Administrator email is required.' }
$secure1 = Read-Host 'Enter a new password (10-128 characters, letters and digits required)' -AsSecureString
$secure2 = Read-Host 'Confirm the new password' -AsSecureString
$ptr1 = [IntPtr]::Zero
$ptr2 = [IntPtr]::Zero
try {
    $ptr1 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure1)
    $ptr2 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure2)
    $plain1 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr1)
    $plain2 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr2)
    if ($plain1 -cne $plain2) { throw 'The passwords do not match. No database changes were made.' }
    $env:MOAUM_RECOVERY_EMAIL = $email.Trim().ToLowerInvariant()
    $env:MOAUM_RECOVERY_PASSWORD = $plain1
    node .\scripts\recover-admin.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Recovery failed. Review the error above; do not retry until the cause is understood.' }
}
finally {
    Remove-Item Env:\MOAUM_RECOVERY_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:\MOAUM_RECOVERY_EMAIL -ErrorAction SilentlyContinue
    if ($ptr1 -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr1) }
    if ($ptr2 -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr2) }
    if ($secure1) { $secure1.Dispose() }
    if ($secure2) { $secure2.Dispose() }
    Remove-Variable plain1, plain2, secure1, secure2 -ErrorAction SilentlyContinue
}
