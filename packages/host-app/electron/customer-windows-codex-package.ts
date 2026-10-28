import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';

/** Reviewed current-user official guest app admission; Host OAuth uses its separate CLI helper.
 * Caller supplies its own private staging directory as $parent. Existing apps are preserved.
 */
export const customerWindowsCodexPackage = String.raw`
# Fixed reviewed official package, registered for this enrolled guest user only.
# Existing differing installations are preserved; there is no Store-page fallback.
$vendor=@(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue)
if($vendor.Count -eq 0){
 $package=Join-Path $parent ('codex-'+[guid]::NewGuid().ToString()+'.msix')
 try{
  $cachedPackage=Join-Path $parent 'native-baseline-${customerWindowsCodexRelease.sha256}.zip'
  if(Test-Path -LiteralPath $cachedPackage){
   $cachedItem=Get-Item -LiteralPath $cachedPackage -Force;$cachedAcl=Get-Acl -LiteralPath $cachedPackage
   $cachedSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
   if($cachedItem.PSIsContainer -or ($cachedItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $cachedAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $cachedSid){throw 'Original private vendor cache required'}
   foreach($rule in $cachedAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($cachedSid,'S-1-5-18')){throw 'Original private vendor cache required'}}
   [IO.File]::Copy($cachedPackage,$package,$false)
  }else{Invoke-WebRequest -UseBasicParsing -Uri '${customerWindowsCodexRelease.url}' -OutFile $package -MaximumRedirection 0 -TimeoutSec 240}
  $st=Get-Item -LiteralPath $package -Force
  if(($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -ne ${customerWindowsCodexRelease.bytes}){throw 'Reviewed official Codex package required'}
  # Hold exact reviewed bytes against replacement/writes through OS registration.
  $held=[IO.File]::Open($package,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try{
  $sha=[Security.Cryptography.SHA256]::Create()
  try{$digest=([BitConverter]::ToString($sha.ComputeHash($held))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
  if($held.Length -ne ${customerWindowsCodexRelease.bytes} -or $held.Length -ne $st.Length -or $digest -cne '${customerWindowsCodexRelease.sha256}'){throw 'Reviewed official Codex package required'}
  $held.Position=0
  $signature=Get-AuthenticodeSignature -LiteralPath $package
  if($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or $signature.SignerCertificate.Subject -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Verified official Codex publisher required'}
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip=[IO.Compression.ZipFile]::OpenRead($package)
  try{
   $manifestEntry=$zip.GetEntry('AppxManifest.xml');if(!$manifestEntry -or $manifestEntry.Length -lt 1 -or $manifestEntry.Length -gt 65536){throw 'Bounded official app manifest required'}
   $settings=New-Object Xml.XmlReaderSettings;$settings.DtdProcessing='Prohibit';$settings.XmlResolver=$null
   $stream=$manifestEntry.Open();$reader=[Xml.XmlReader]::Create($stream,$settings)
   try{$manifest=New-Object Xml.XmlDocument;$manifest.XmlResolver=$null;$manifest.Load($reader)}finally{$reader.Dispose();$stream.Dispose()}
   $identity=$manifest.DocumentElement.Identity
   if($identity.Name -cne 'OpenAI.Codex' -or $identity.Version -cne '${customerWindowsCodexRelease.version}' -or $identity.ProcessorArchitecture -cne 'x64' -or $identity.Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Reviewed official app identity required'}
  }finally{$zip.Dispose()}
  if([Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0){
   Add-AppxPackage -Path $package -ErrorAction Stop|Out-Null
  }else{
   # Store registration uses this same user's logged-in desktop, including when
   # the shared setup script arrived through a noninteractive SSH service token.
   $nativeInstallSid=[Security.Principal.WindowsIdentity]::GetCurrent().User
   $nativeDesktopUser=[string](Get-CimInstance Win32_ComputerSystem).UserName
   if(!$nativeDesktopUser -or ([Security.Principal.NTAccount]::new($nativeDesktopUser)).Translate([Security.Principal.SecurityIdentifier]).Value -cne $nativeInstallSid.Value){throw 'Original logged-in package user required'}
   $nativeInstallHardware=[string](Get-CimInstance Win32_ComputerSystemProduct).UUID
   $nativeInstallId=[guid]::NewGuid().ToString()
   $nativeInstallTask='Aglit current-user Codex install '+$nativeInstallId
   $nativeInstallScript=Join-Path $parent ('codex-user-install-'+$nativeInstallId+'.ps1')
   $nativeInstallResult=Join-Path $parent ('codex-user-install-'+$nativeInstallId+'.json')
   $nativeInstallText=@'
$ErrorActionPreference='Stop'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if($sid.Value -cne '@@SID@@' -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0 -or (Get-CimInstance Win32_ComputerSystemProduct).UUID -cne '@@HARDWARE@@'){throw 'Original interactive package user required'}
try{
 if((Get-FileHash -LiteralPath '@@PACKAGE@@' -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsCodexRelease.sha256}'){throw 'Pinned official package required'}
 Add-AppxPackage -Path '@@PACKAGE@@' -ErrorAction Stop|Out-Null
 $result=@{kind='aglit-current-user-appx-v1';id='@@ID@@';sid=$sid.Value;success=$true;nativeClass='';nativeCode=0}
}catch{$result=@{kind='aglit-current-user-appx-v1';id='@@ID@@';sid=$sid.Value;success=$false;nativeClass=$_.Exception.GetType().Name;nativeCode=[int]$_.Exception.HResult}}
$path='@@RESULT@@';$temporary=$path+'.partial'
[IO.File]::WriteAllText($temporary,($result|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
Set-Acl -LiteralPath $temporary -AclObject $acl
[IO.File]::Move($temporary,$path)
'@
   $nativeInstallText=$nativeInstallText.Replace('@@SID@@',$nativeInstallSid.Value).Replace('@@HARDWARE@@',$nativeInstallHardware).Replace('@@PACKAGE@@',$package.Replace("'","''")).Replace('@@RESULT@@',$nativeInstallResult.Replace("'","''")).Replace('@@ID@@',$nativeInstallId)
   $nativeInstallRegistered=$false;$nativeInstallHeld=$null
   $nativeInstallPowerShell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
   $nativeInstallArguments='-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "'+$nativeInstallScript+'"'
   try{
    if((Test-Path -LiteralPath $nativeInstallScript) -or (Test-Path -LiteralPath $nativeInstallResult) -or (Get-ScheduledTask -TaskName $nativeInstallTask -ErrorAction SilentlyContinue)){throw 'Fresh private package task required'}
    [IO.File]::WriteAllText($nativeInstallScript,$nativeInstallText,[Text.UTF8Encoding]::new($true))
    $nativeInstallAcl=[Security.AccessControl.FileSecurity]::new();$nativeInstallAcl.SetOwner($nativeInstallSid);$nativeInstallAcl.SetAccessRuleProtection($true,$false)
    foreach($who in @($nativeInstallSid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$nativeInstallAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
    Set-Acl -LiteralPath $nativeInstallScript -AclObject $nativeInstallAcl
    $nativeInstallHeld=[IO.File]::Open($nativeInstallScript,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    $nativeInstallAction=New-ScheduledTaskAction -Execute $nativeInstallPowerShell -Argument $nativeInstallArguments -WorkingDirectory $parent
    $nativeInstallPrincipal=New-ScheduledTaskPrincipal -UserId $nativeInstallSid.Value -LogonType Interactive -RunLevel Highest
    $nativeInstallSettings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::FromMinutes(10)) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $nativeInstallTask -Action $nativeInstallAction -Principal $nativeInstallPrincipal -Settings $nativeInstallSettings|Out-Null
    $nativeInstallRegistered=$true;Start-ScheduledTask -TaskName $nativeInstallTask
    $nativeInstallDeadline=[DateTime]::UtcNow.AddMinutes(9)
    while(!(Test-Path -LiteralPath $nativeInstallResult)){
     if([DateTime]::UtcNow -ge $nativeInstallDeadline){throw 'Original user package registration timed out'}
     if((Get-ScheduledTask -TaskName $nativeInstallTask).State -eq 'Ready' -and (Get-ScheduledTaskInfo -TaskName $nativeInstallTask).LastTaskResult -notin @(0,267011)){throw 'Original package task failed'}
     Start-Sleep -Milliseconds 500
    }
    $nativeResultItem=Get-Item -LiteralPath $nativeInstallResult -Force;$nativeResultAcl=Get-Acl -LiteralPath $nativeInstallResult
    if($nativeResultItem.PSIsContainer -or ($nativeResultItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $nativeResultItem.Length -gt 1024 -or $nativeResultAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $nativeInstallSid.Value -or !$nativeResultAcl.AreAccessRulesProtected){throw 'Private original package result required'}
    foreach($rule in $nativeResultAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($nativeInstallSid.Value,'S-1-5-18')){throw 'Private package result access required'}}
    $nativeInstallRecord=Get-Content -LiteralPath $nativeInstallResult -Raw|ConvertFrom-Json
    if((@($nativeInstallRecord.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'id,kind,nativeClass,nativeCode,sid,success' -or $nativeInstallRecord.kind -cne 'aglit-current-user-appx-v1' -or $nativeInstallRecord.id -cne $nativeInstallId -or $nativeInstallRecord.sid -cne $nativeInstallSid.Value -or $nativeInstallRecord.success -isnot [bool] -or ($nativeInstallRecord.nativeCode -isnot [int] -and $nativeInstallRecord.nativeCode -isnot [long]) -or $nativeInstallRecord.nativeCode -lt [int]::MinValue -or $nativeInstallRecord.nativeCode -gt [int]::MaxValue -or ($nativeInstallRecord.success -and ($nativeInstallRecord.nativeClass -cne '' -or $nativeInstallRecord.nativeCode -ne 0)) -or (!$nativeInstallRecord.success -and $nativeInstallRecord.nativeClass -cnotmatch '^[A-Za-z][A-Za-z0-9]{0,95}Exception$')){throw 'Original package result required'}
    if(!$nativeInstallRecord.success){[Console]::Error.WriteLine('NativeUserAppxRegistration='+$nativeInstallRecord.nativeClass+':'+$nativeInstallRecord.nativeCode);throw 'Original user package registration failed'}
   }finally{
    if($nativeInstallRegistered){
     $nativeCleanupTask=Get-ScheduledTask -TaskName $nativeInstallTask -ErrorAction Stop
     $nativeCleanupUser=[string]$nativeCleanupTask.Principal.UserId
     $nativeCleanupSid=if($nativeCleanupUser -match '^S-1-'){[Security.Principal.SecurityIdentifier]::new($nativeCleanupUser)}else{([Security.Principal.NTAccount]::new($nativeCleanupUser)).Translate([Security.Principal.SecurityIdentifier])}
     if($nativeCleanupSid.Value -cne $nativeInstallSid.Value -or $nativeCleanupTask.Principal.LogonType -ne 'Interactive' -or $nativeCleanupTask.Principal.RunLevel -ne 'Highest' -or @($nativeCleanupTask.Actions).Count -ne 1 -or $nativeCleanupTask.Actions[0].Execute -cne $nativeInstallPowerShell -or $nativeCleanupTask.Actions[0].Arguments -cne $nativeInstallArguments -or $nativeCleanupTask.Actions[0].WorkingDirectory -cne $parent){throw 'Changed package task preserved'}
     if($nativeCleanupTask.State -eq 'Running'){Stop-ScheduledTask -TaskName $nativeInstallTask};Unregister-ScheduledTask -TaskName $nativeInstallTask -Confirm:$false
    }
    if($nativeInstallHeld){$nativeInstallHeld.Dispose()}
    foreach($nativeFile in @($nativeInstallScript,$nativeInstallResult,($nativeInstallResult+'.partial'))){
     if(Test-Path -LiteralPath $nativeFile){$nativeItem=Get-Item -LiteralPath $nativeFile -Force;$nativeAcl=Get-Acl -LiteralPath $nativeFile;if($nativeItem.PSIsContainer -or ($nativeItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $nativeAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $nativeInstallSid.Value -or !$nativeAcl.AreAccessRulesProtected){throw 'Changed private package staging preserved'};Remove-Item -LiteralPath $nativeFile}
    }
   }
  }
  $vendor=@(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop)
  if($vendor.Count -ne 1 -or $vendor[0].Status -ne 'Ok' -or $vendor[0].SignatureKind -ne 'Store' -or $vendor[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or $vendor[0].Version.ToString() -cne '${customerWindowsCodexRelease.version}'){throw 'Reviewed current-user Store registration required'}
  }finally{$held.Dispose()}
 }finally{if(Test-Path -LiteralPath $package){Remove-Item -LiteralPath $package -Force}}
}
if($vendor.Count -ne 1 -or $vendor[0].Status -ne 'Ok' -or $vendor[0].SignatureKind -ne 'Store' -or $vendor[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or $vendor[0].Version.ToString() -cnotin @('26.1007.9446.0','${customerWindowsCodexRelease.version}','26.1016.8120.0','26.1016.8622.0','26.1021.2667.0','26.1021.3705.0','26.1023.6123.0')){throw 'Reviewed current-user official Codex Store registration required'}
$vendorPackage=$vendor[0]
if($vendorPackage.Name -ne 'OpenAI.Codex' -or !$vendorPackage.PackageFamilyName -or !$vendorPackage.InstallLocation){throw 'Actual OpenAI Store package required'}
`;
