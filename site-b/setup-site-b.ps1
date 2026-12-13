$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path $PSScriptRoot).Path
$EnvFile = Join-Path $Root '.env'
$Example = Join-Path $Root '.env.example'
function New-Secret([int]$Bytes) { $b=New-Object byte[] $Bytes; $r=[System.Security.Cryptography.RandomNumberGenerator]::Create();try{$r.GetBytes($b)}finally{$r.Dispose()};[Convert]::ToBase64String($b).TrimEnd('=').Replace('+','-').Replace('/','_') }
function Get-Value([string]$Text,[string]$Name){$m=[regex]::Match($Text,'(?m)^'+[regex]::Escape($Name)+'=(.*)$');if($m.Success){return $m.Groups[1].Value.Trim().Trim('"').Trim("'")};return $null}
function Set-Value([string]$Text,[string]$Name,[string]$Value){$line=$Name+'='+$Value;$pattern='(?m)^'+[regex]::Escape($Name)+'=.*$';if([regex]::IsMatch($Text,$pattern)){return [regex]::Replace($Text,$pattern,[System.Text.RegularExpressions.MatchEvaluator]{param($m)$line})};return $Text.TrimEnd()+"`r`n"+$line+"`r`n"}
if(!(Test-Path $EnvFile)){Copy-Item $Example $EnvFile}
$text=[System.IO.File]::ReadAllText($EnvFile)
$token=Get-Value $text 'SITE_B_PEER_TOKEN';if(!$token -or $token -like 'REPLACE_*'){$token=New-Secret 48}
$password=Get-Value $text 'OFFSITE_ADMIN_PASSWORD';if(!$password -or $password -like 'REPLACE_*'){$password=New-Secret 24}
$restoreToken=Get-Value $text 'SITE_A_RESTORE_TOKEN';if(!$restoreToken -or $restoreToken -like 'REPLACE_*'){$restoreToken=New-Secret 48}
$text=Set-Value $text 'SITE_B_PEER_TOKEN' $token
$text=Set-Value $text 'OFFSITE_ADMIN_PASSWORD' $password
$text=Set-Value $text 'SITE_A_RESTORE_TOKEN' $restoreToken
$siteId=Get-Value $text 'SITE_B_ID';if(!$siteId){$text=Set-Value $text 'SITE_B_ID' 'MOAUM-SITE-B'}
$siteAUrl=Get-Value $text 'SITE_A_URL';if(!$siteAUrl){$text=Set-Value $text 'SITE_A_URL' 'http://127.0.0.1:3000'}
$proxyIp=Get-Value $text 'OFFSITE_TRUSTED_PROXY_IP';if(!$proxyIp){$text=Set-Value $text 'OFFSITE_TRUSTED_PROXY_IP' '127.0.0.1'}
[System.IO.File]::WriteAllText($EnvFile,$text,(New-Object System.Text.UTF8Encoding($false)))
Write-Host 'Site B .env is ready.' -ForegroundColor Green
Write-Host 'Peer token (paste into Site A Administration):' -ForegroundColor Cyan;Write-Host $token
Write-Host 'Independent Site B administrator:' (Get-Value $text 'OFFSITE_ADMIN_EMAIL')
Write-Host 'Site B administrator password (store securely):' -ForegroundColor Cyan;Write-Host $password
Write-Host 'Restore channel token (add the SAME value as OFFSITE_RESTORE_TOKEN to Site A .env):' -ForegroundColor Cyan;Write-Host $restoreToken
Write-Host 'Start with: npm start'
