param([Parameter(Mandatory=$true)][string]$ChromePath,[switch]$EnsureRunning)
$ErrorActionPreference='Stop'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$chrome=Get-Item -LiteralPath $ChromePath -Force
$signature=Get-AuthenticodeSignature -LiteralPath $chrome.FullName
if($chrome.PSIsContainer -or ($chrome.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)O=Google (LLC|Inc\.)(,|$)'){throw 'Verified native Chrome required'}
$preferences=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Google\Chrome\User Data\Default\Preferences'
if((Test-Path -LiteralPath $preferences -PathType Leaf) -and !$EnsureRunning){return}
# Chrome creates its own profile and applies the existing Store policy. Never
# fabricate Preferences or extension registration. Use the real desktop user's
# limited interactive token, rather than the PowerShell Direct service session.
$running=@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'"|Where-Object {$_.SessionId -gt 0 -and $_.ExecutablePath -ieq $chrome.FullName}|ForEach-Object {try{if((Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction Stop).Sid -ceq $sid.Value){$_}}catch{}})
if(!$running.Count){
if([Diagnostics.Process]::GetCurrentProcess().SessionId -gt 0){
 Start-Process -FilePath $chrome.FullName -ArgumentList @('--no-first-run','--no-default-browser-check','--start-minimized','about:blank') -WindowStyle Hidden
}else{
$name='Aglit Native Chrome Profile'
$arguments='--no-first-run --no-default-browser-check --start-minimized about:blank'
$task=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if($task){
 try{$account=[string]$task.Principal.UserId;$taskSid=if($account -match '^S-1-'){[Security.Principal.SecurityIdentifier]::new($account)}else{([Security.Principal.NTAccount]::new($account)).Translate([Security.Principal.SecurityIdentifier])}}catch{throw 'Existing Chrome profile task preserved'}
 if($taskSid.Value -cne $sid.Value -or $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or @($task.Actions).Count -ne 1 -or $task.Actions[0].Execute -ine $chrome.FullName -or $task.Actions[0].Arguments -cne $arguments){throw 'Existing Chrome profile task preserved'}
}else{
 $action=New-ScheduledTaskAction -Execute $chrome.FullName -Argument $arguments
 $principal=New-ScheduledTaskPrincipal -UserId $sid.Value -LogonType Interactive -RunLevel Limited
 Register-ScheduledTask -TaskName $name -Action $action -Principal $principal|Out-Null
}
Start-ScheduledTask -TaskName $name
}
}
$deadline=[DateTime]::UtcNow.AddSeconds(45)
while(!(Test-Path -LiteralPath $preferences -PathType Leaf)){
 if([DateTime]::UtcNow -ge $deadline){throw 'Native Chrome profile initialization remains unconfirmed'}
 Start-Sleep -Milliseconds 500
}
