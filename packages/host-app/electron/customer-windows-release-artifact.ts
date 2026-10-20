import {parseReceipt,publicReleaseUrl,type ReleaseReceipt} from '../../../scripts/deploy/github-package-contract.cjs';
import {computeBuildIdentity} from '../../desktop-app/scripts/utils/build-info-fingerprint.js';
import type {CustomerPublicReleaseCheck} from '../../host-setup-shared/src/contracts/customer-public-release-check';
import {releaseHash,releaseNative,releaseStore,releaseHeldParentsPrelude} from './customer-windows-release-native';

/** Reads only public GitHub bytes. Receipt inputs are selectors, not authority. */
export async function admitWindowsPublicRelease(profile:string,selector:CustomerPublicReleaseCheck) {
 const repository=publicReleaseUrl(selector.package,'https://github.com/Aglit-AI/'+selector.package+'-release'+(selector.channel==='canary'?'-canary':''));
 const response=await fetch(repository+'/releases/download/v'+selector.version+'/github-release-win.json',{redirect:'follow',signal:AbortSignal.timeout(30000),headers:{'User-Agent':'Aglit-Host-Release-Check'}});
 if(!response.ok||!response.body)throw Error('Exact public Windows release receipt unavailable');
 const chunks:Buffer[]=[];let size=0;for await(const chunk of response.body as any){size+=chunk.length;if(size>65536)throw Error('Bounded public receipt required');chunks.push(Buffer.from(chunk));}
 const receipt=parseReceipt(JSON.parse(Buffer.concat(chunks).toString('utf8'))) as ReleaseReceipt;
 if(receipt.package!==selector.package||receipt.platform!=='win'||receipt.sourceCommit!==selector.sourceCommit||receipt.version!==selector.version||releaseHash(JSON.stringify(receipt))!==selector.receiptSha256)throw Error('Selected public release differs');
 const asset=receipt.assets.find(row=>row.name.endsWith('.zip'));if(!asset)throw Error('Exact inspected public ZIP required');
 await releaseStore(profile);
 const raw=JSON.parse(await releaseNative(publicZipProgram,{repository,version:receipt.version,asset,package:receipt.package},240000,2*1024**2));
 if(raw.zipSha256!==asset.sha256||raw.zipBytes!==asset.size)throw Error('Actual public artifact differs');
 if(selector.package==='desktop-app'){
  const bytes=Buffer.from(raw.buildInfo,'base64'),info=JSON.parse(bytes.toString('utf8')),seen=new Set();
  if(bytes.length>1024**2||info.gitCommit!==receipt.sourceCommit||info.version!==receipt.version||info.dirty!==false||!Array.isArray(info.files)||info.files.length<1||info.files.length>50000)throw Error('Public Desktop build manifest differs');
  for(const row of info.files){if(!row||typeof row.path!=='string'||!row.path||row.path.length>2048||seen.has(row.path)||!/^[a-f0-9]{64}$/.test(row.sha256)||!Number.isSafeInteger(row.bytes)||row.bytes<0)throw Error('Public runtime file manifest differs');seen.add(row.path);}
  const computed=computeBuildIdentity(info);
  if(computed.fingerprint!==info.fingerprint||computed.buildId!==info.buildId)throw Error('Public runtime fingerprint differs');
  return Object.freeze({receipt,zipSha256:asset.sha256,zipBytes:asset.size,buildInfoSha256:releaseHash(bytes),buildFingerprint:computed.fingerprint});
 }
 const entry=JSON.parse(Buffer.from(raw.entry,'base64').toString('utf8'));
 if(!raw.hostFiles||Object.keys(raw.hostFiles).sort().join(',')!=='asarSha256,entrySha256,executableSha256'||!Object.values(raw.hostFiles).every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)))throw Error('Closed public Host byte identity required');
 if(entry.kind!=='aglit-customer-controller-entry-v1'||entry.sourceCommit!==selector.sourceCommit||raw.installedEqual!==true||raw.version!==selector.version)throw Error('Actual running Host differs from exact public artifact');
 return Object.freeze({receipt,zipSha256:asset.sha256,zipBytes:asset.size,hostFiles:raw.hostFiles as {executableSha256:string;asarSha256:string;entrySha256:string}});
}
// The exact receipt-sized download is retained in the existing fixed private
// profile; never extracted or executed. FileSecurity is installed at CREATE_NEW,
// including elevated native tokens whose default owner is Administrators.
const publicZipProgram=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$root=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host'
$directory=Join-Path $root 'public-release-check-v1'
function Private($p){$i=Get-Item -LiteralPath $p -Force;$a=Get-Acl -LiteralPath $p;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value-or !$a.AreAccessRulesProtected){throw 'Original private public artifact required'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow'-or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Original private public artifact required'}}}
`+releaseHeldParentsPrelude+String.raw`
$parent=$directory;while($parent){[AglitReleaseParents]::Hold($parent);$next=[IO.Path]::GetDirectoryName($parent);if($next -eq $parent){break};$parent=$next}
Private $root;Private $directory
if($r.repository -cnotmatch '^https://github\.com/Aglit-AI/(desktop-app|host-app)-release(-canary)?$'-or $r.version -cnotmatch '^\d+\.\d+\.\d+$'-or $r.asset.sha256 -cnotmatch '^[a-f0-9]{64}$'-or $r.asset.name -cnotmatch '^Aglit\.(AI|Customer)-[0-9.]+-(win|windows)-x64\.zip$'-or $r.asset.size -lt 1-or $r.asset.size -gt 2GB){throw 'Fixed public ZIP required'}
$file=Join-Path $directory ('artifact-'+$r.asset.sha256+'.zip')
if(!(Test-Path -LiteralPath $file)){
 $acl=New-Object Security.AccessControl.FileSecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))}
 $partial=$file+'.download-'+[Guid]::NewGuid().ToString();$out=[IO.FileStream]::new($partial,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,131072,[IO.FileOptions]::WriteThrough,$acl)
 try{
  $request=[Net.HttpWebRequest]::Create($r.repository+'/releases/download/v'+$r.version+'/'+$r.asset.name);$request.Timeout=30000;$request.ReadWriteTimeout=30000;$request.UserAgent='Aglit-Host-Release-Check';$request.AllowAutoRedirect=$true
  $response=$request.GetResponse();try{if([int]$response.StatusCode -ne 200){throw 'Public artifact unavailable'};$inputStream=$response.GetResponseStream();$buffer=New-Object byte[] 131072;$total=[long]0;while(($n=$inputStream.Read($buffer,0,$buffer.Length))-gt 0){$total+=$n;if($total -gt $r.asset.size){throw 'Bounded public artifact required'};$out.Write($buffer,0,$n)};if($total -ne $r.asset.size){throw 'Complete public artifact required'};$out.Flush($true);$out.Position=0;$digest=[Security.Cryptography.SHA256]::Create();try{$received=([BitConverter]::ToString($digest.ComputeHash($out))).Replace('-','').ToLowerInvariant()}finally{$digest.Dispose()};if($received -cne $r.asset.sha256){throw 'Actual complete public artifact required'}}finally{$response.Dispose()}
 }finally{$out.Dispose()}
 Private $root;Private $directory;Private $partial;[IO.File]::Move($partial,$file)
}
Private $file
$stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 if($stream.Length -ne $r.asset.size){throw 'Exact public artifact size required'}
 $sha=[Security.Cryptography.SHA256]::Create();try{$hash=([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()};if($hash -cne $r.asset.sha256){throw 'Exact public artifact hash required'};$stream.Position=0
 Add-Type -AssemblyName System.IO.Compression
 $zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read,$true)
 try{
  if($zip.Entries.Count -lt 1-or $zip.Entries.Count -gt 100000){throw 'Bounded public ZIP required'}
  $seen=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase);$expanded=[long]0
  foreach($e in $zip.Entries){$name=$e.FullName.TrimEnd('/');if(!$seen.Add($name)-or $name -match '(^/|\\|:|[\x00-\x1f]|(^|/)\.{1,2}(/|$)|//)'-or (($e.ExternalAttributes -shr 16)-band 0xF000)-eq 0xA000){throw 'Canonical public ZIP members required'};$expanded+=$e.Length;if($expanded -gt 20GB-or $e.Length -gt 4GB){throw 'Bounded expanded public ZIP required'}}
  function Entry($name,$maximum){$e=$zip.GetEntry($name);if(!$e-or $e.Length -lt 1-or $e.Length -gt $maximum){throw 'Exact public ZIP member required'};return $e}
  function Bytes($e){$s=$e.Open();try{$m=[IO.MemoryStream]::new();try{$buffer=New-Object byte[] 65536;while(($n=$s.Read($buffer,0,$buffer.Length))-gt 0){if($m.Length+$n -gt $e.Length){throw 'Bounded public ZIP member required'};$m.Write($buffer,0,$n)};if($m.Length -ne $e.Length){throw 'Complete ZIP member required'};return ,$m.ToArray()}finally{$m.Dispose()}}finally{$s.Dispose()}}
  function HashEntry($e){$s=$e.Open();$sha=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($sha.ComputeHash($s))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose();$s.Dispose()}}
  $result=@{zipSha256=$hash;zipBytes=$stream.Length}
  if($r.package -ceq 'desktop-app'){$result.buildInfo=[Convert]::ToBase64String((Bytes (Entry 'resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json' 1MB)))}
  elseif($r.package -ceq 'host-app'){
   $installed=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Aglit AI';$exe=Join-Path $installed 'Aglit AI.exe'
   $result.hostFiles=@{executableSha256=(HashEntry (Entry 'Aglit AI.exe' 1GB));asarSha256=(HashEntry (Entry 'resources/app.asar' 1GB));entrySha256=(HashEntry (Entry 'resources/customer-host-entry.json' 16384))}
   $result.entry=[Convert]::ToBase64String((Bytes (Entry 'resources/customer-host-entry.json' 16384)))
   $result.installedEqual=$true
   foreach($pair in @(@('Aglit AI.exe','executableSha256'),@('resources\app.asar','asarSha256'),@('resources\customer-host-entry.json','entrySha256'))){$p=Join-Path $installed $pair[0];$i=Get-Item -LiteralPath $p -Force;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-or (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() -cne $result.hostFiles[$pair[1]]){throw 'Installed Host bytes differ from public ZIP'}}
   $result.version=(Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
  }else{throw 'Fixed public package required'}
  Private $root;Private $directory;Private $file;$result|ConvertTo-Json -Depth 6 -Compress
 }finally{$zip.Dispose()}
}finally{$stream.Dispose()}
`;
