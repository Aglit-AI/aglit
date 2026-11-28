@echo off
rem Private fresh-guest setup only. Disable the one-time login immediately;
rem LogonCount alone has a documented Windows off-by-one issue.
reg.exe add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v AutoLogonCount /t REG_DWORD /d 0 /f >nul
if errorlevel 1 exit /b 1
reg.exe add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v AutoAdminLogon /t REG_SZ /d 0 /f >nul
if errorlevel 1 exit /b 1
reg.exe delete "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v DefaultPassword /f >nul 2>&1
powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop';$candidates=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=5'|ForEach-Object {Join-Path $_.DeviceID 'VBoxWindowsAdditions.exe';Join-Path $_.DeviceID 'vboxadditions\VBoxWindowsAdditions.exe'});$exe=@($candidates|Where-Object {Test-Path -LiteralPath $_})|Select-Object -First 1;if(!$exe){throw 'Guest integration media unavailable'};$sig=Get-AuthenticodeSignature -LiteralPath $exe;if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '(^|,\s*)O=(Oracle Corporation|\x22Oracle America, Inc\.\x22)(,|$)'){throw 'Signed guest integration required'};$p=Start-Process -FilePath $exe -ArgumentList '/S' -PassThru -Wait;if($p.ExitCode -notin @(0,3010)){throw 'Guest integration installation failed'}"
exit /b %errorlevel%
