import {customerWindowsGuestUiRelay} from './customer-windows-guest-ui-relay';

const freshPrelude=String.raw`const ownerKeys='enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId';
const markerPath=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest','profile','native-local-owner.json');
function assertScope(){const st=fs.lstatSync(markerPath);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4096)throw Error();const owner=JSON.parse(fs.readFileSync(markerPath,'utf8'));if(!owner||Object.keys(owner).sort().join(',')!==ownerKeys||Object.keys(scope).some(k=>owner[k]!==scope[k]))throw Error();}`;
const freshScope=String.raw`if(!scope){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!==ownerKeys||v.kind!=='customer-windows-local-guest-owner-v1'||!uuid.test(v.installationId)||!uuid.test(v.guestHardwareId)||!uuid.test(v.enrollmentRevision)||v.vmId!=='aglit-'+v.guestHardwareId||! /^customer-windows:[a-f0-9]{64}$/.test(v.hostBinding)||! /^S-1-5-21-(\d+-){3}\d+$/.test(v.guestSid))throw Error();scope=Object.freeze(v);assertScope();return;}`;
const managedPrelude=String.raw`
const crypto=require('node:crypto');
const profile=path.join(process.env.APPDATA,'Aglit AI'),keyFile=path.join(profile,'app-rsa-key.pem'),sdkFile=path.join(profile,'ipc','sdk-ipc.json');
function privateBytes(file,max){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>max)throw Error();return fs.readFileSync(file);}
function assertScope(){const bytes=privateBytes(keyFile,16384);try{const key=crypto.createPublicKey(crypto.createPrivateKey(bytes));if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength<2048||crypto.createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex')!==scope.publicKeyFingerprint)throw Error();}finally{bytes.fill(0);}}
`;
const managedScope=String.raw`
if(!scope){
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='challenge,deviceId,kind,publicKeyFingerprint,vmId'||v.kind!=='aglit-managed-windows-guest-ui-scope-v1'||! /^[a-f0-9]{16}$/.test(v.deviceId)||! /^[a-f0-9]{64}$/.test(v.challenge)||! /^[a-f0-9]{64}$/.test(v.publicKeyFingerprint)||! /^[a-f0-9-]{36}$/.test(v.vmId))throw Error();
 scope=Object.freeze(v);assertScope();
 const key=privateBytes(keyFile,16384),sdkBytes=privateBytes(sdkFile,16384);
 try{
  const sdk=JSON.parse(sdkBytes.toString('utf8')),url=new URL(sdk.httpBaseUrl);
  if(url.protocol!=='http:'||!['127.0.0.1','localhost'].includes(url.hostname)||url.port!=='49117'||url.pathname!=='/'||url.username||url.password||url.search||url.hash||typeof sdk.token!=='string'||! /^[A-Za-z0-9._~-]{16,8190}$/.test(sdk.token))throw Error();
  const body=Buffer.from('aglit-managed-windows-guest-ui-v1\n'+scope.deviceId+'\n'+scope.vmId+'\n'+scope.challenge);
  const signature=crypto.sign('sha256',body,key).toString('base64');body.fill(0);
  send({kind:'aglit-managed-windows-guest-ui-ready-v1',deviceId:scope.deviceId,vmId:scope.vmId,challenge:scope.challenge,publicKeyFingerprint:scope.publicKeyFingerprint,signature,sdkToken:sdk.token});sdk.token=null;
 }finally{key.fill(0);sdkBytes.fill(0);}
 return;
}
`;
if(!customerWindowsGuestUiRelay.includes(freshPrelude)||!customerWindowsGuestUiRelay.includes(freshScope))throw new Error('Native relay scope closure changed');
export const customerWindowsManagedGuestUiRelay=customerWindowsGuestUiRelay.replace(freshPrelude,managedPrelude).replace(freshScope,managedScope);

/** Shared native guest admission for existing SSH and PowerShell Direct. No
 * SDK credentials leave until the pinned Node produces its registered-key proof. */
export const managedWindowsGuestAdmission=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
if((@($scope.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'guestHardwareId,guestNodePath,guestNodeSha256,guestSid,proof' -or $scope.guestSid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or $scope.guestHardwareId -cnotmatch '^[a-f0-9-]{36}$' -or $scope.guestNodeSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Closed original managed guest scope required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $scope.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $scope.guestHardwareId){throw 'Original managed guest identity changed'}
function PrivateGuestFile([string]$file,[int]$limit){
 $item=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt $limit -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original private guest resource required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Original private guest resource required'}}
 for($at=Split-Path -Parent $file;$at;$at=Split-Path -Parent $at){$dir=Get-Item -LiteralPath $at -Force;if(!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical original guest resource required'}}
}
$node=[string]$scope.guestNodePath
if(![IO.Path]::IsPathRooted($node) -or [IO.Path]::GetFullPath($node) -ine $node -or [IO.Path]::GetFileName($node) -ine 'node.exe'){throw 'Original admitted guest Node required'}
$nodeItem=Get-Item -LiteralPath $node -Force
if($nodeItem.PSIsContainer -or ($nodeItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne $scope.guestNodeSha256){throw 'Original admitted guest Node bytes changed'}
for($at=Split-Path -Parent $node;$at;$at=Split-Path -Parent $at){$dir=Get-Item -LiteralPath $at -Force;if(!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical admitted guest Node required'}}
$profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI'
PrivateGuestFile (Join-Path $profile 'app-rsa-key.pem') 16384
PrivateGuestFile (Join-Path $profile 'ipc\sdk-ipc.json') 16384
$info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node
$info.Arguments='-e "eval(Buffer.from(''__MANAGED_RELAY__'',''base64'').toString(''utf8''))"'
$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
$info.EnvironmentVariables.Clear()
foreach($name in @('SystemRoot','WINDIR','TEMP','TMP','APPDATA','LOCALAPPDATA','USERPROFILE')){if([Environment]::GetEnvironmentVariable($name)){$info.EnvironmentVariables[$name]=[Environment]::GetEnvironmentVariable($name)}}
$info.EnvironmentVariables['APPDATA']=[Environment]::GetFolderPath('ApplicationData')
`.replace('__MANAGED_RELAY__',Buffer.from(customerWindowsManagedGuestUiRelay).toString('base64'));

export const managedWindowsGuestSshProgram=String.raw`
$child=$null
try{
 # Reuse the bootstrap's original overlapped stream; never wrap its handle twice.
 if($nativeInput -isnot [IO.FileStream] -or !$nativeInput.IsAsync -or !$nativeInput.CanRead){throw 'Original overlapped guest input required'}
 if(!$scope){throw 'Private scope unavailable'}
 __ADMISSION__
 $child=[Diagnostics.Process]::new();$child.StartInfo=$info;if(!$child.Start()){throw 'Original guest relay unavailable'}
 $child.StandardInput.WriteLine(($scope.proof|ConvertTo-Json -Compress));$child.StandardInput.Flush()
 $toGuest=[AglitManagedGuestInput]::Pump($nativeInput,$child.StandardInput.BaseStream);$fromGuest=$child.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput());$errors=$child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
 while(!$child.WaitForExit(100)){if($toGuest.IsCompleted){$child.StandardInput.Close()};if($toGuest.IsFaulted -or $fromGuest.IsFaulted){throw 'Original guest relay detached'}}
 $fromGuest.GetAwaiter().GetResult();if($child.ExitCode -ne 0){throw 'Original guest relay failed'}
}catch{[Console]::Error.WriteLine('Original managed guest transport unavailable');exit 1}
finally{if($child){if(!$child.HasExited){$child.Kill();$child.WaitForExit(5000)|Out-Null};$child.Dispose()}}
`.replace('__ADMISSION__',()=>managedWindowsGuestAdmission);
