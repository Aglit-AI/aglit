#!/usr/bin/env node
'use strict';
// Required public-release checks. No installer, rollout engine, approval or identity grants.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {parseReceipt,publicReleaseUrl,fields}=require('./github-package-contract.cjs');
const {computeBuildIdentity}=require('../../packages/desktop-app/scripts/utils/build-info-fingerprint.js');
const root=path.resolve(__dirname,'../..');
const need=(value,message)=>{if(!value)throw Error(message);};
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const quote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
const {managedMacSuite,managedPublicReleaseChecks:managedMacChecks,completeManagedPublicReleaseToolsProof,managedPublicReleaseToolsProgram,verifyManagedPublicReleaseTools:verifyManagedMac}=require('../../packages/host-setup-shared/src/contracts/managed-public-release-tools.cjs');
const completeManagedMacProof=value=>completeManagedPublicReleaseToolsProof(value,'darwin');
const cohorts={canary:{mac:['Miki'],win:['Joe']},stable:{mac:['Agle','Mike','Milly','Brian'],win:['Eglit','Iris']}};
function selection(packageName,channel,built,registry){
 need(['desktop-app','host-app'].includes(packageName)&&['canary','stable'].includes(channel),'Exact package and release channel required');
 need(built&&['mac','win'].includes(built.platform)&&/^[a-f0-9]{40}$/.test(built.source)&&/^\d+\.\d+\.\d+$/.test(built.version)&&Array.isArray(built.assets)&&built.assets.length===3,'Saved native package build receipt required');
 return cohorts[channel][built.platform].map(name=>{
  const matches=registry.filter(d=>d.deviceName===name&&d.platform===built.platform&&d.rolloutEnabled===true&&d.runtimeTarget!=='host');
  need(matches.length===1&&/^[a-f0-9]{16}$/.test(matches[0].deviceId)&&/^[a-f0-9]{64}$/.test(matches[0].deviceIdentity?.publicKeyFingerprint),'Original enabled cohort member missing: '+name);
  return matches[0];
 });
}
function admitPublic(packageName,built,value){
 const receipt=parseReceipt(value);
 need(receipt.package===packageName&&receipt.platform===built.platform&&receipt.sourceCommit===built.source&&receipt.version===built.version,'Published package source/version/platform differs from saved build');
 need(JSON.stringify(receipt.assets.map(({name,size,sha256})=>({name,size,sha256})))===JSON.stringify(built.assets),'Published package bytes differ from saved build');
 return receipt;
}
function readPublicMacZipInput(built,receipt,packageName,reader){
 need(receipt.package===packageName&&receipt.platform==='mac'&&typeof built.directory==='string'&&path.isAbsolute(built.directory),'Actual public Mac package artifact required');
 const asset=receipt.assets.find(row=>row.name.endsWith('.zip'));
 need(asset&&built.assets.some(row=>row.name===asset.name&&row.size===asset.size&&row.sha256===asset.sha256),'Exact inspected public ZIP required');
 need(['read-public-release-build-info.py','read-public-release-host-info.py'].includes(reader),'Fixed public ZIP reader required');
 const file=path.join(built.directory,asset.name),stat=fs.lstatSync(file);
 const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.mode,s.nlink].join(':');
 need(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size===asset.size&&stat.size>0&&stat.size<=8*1024**3&&fs.realpathSync(file)===file,'Original regular public ZIP required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
 try{
  need(stamp(fs.fstatSync(fd))===stamp(stat),'Public ZIP changed before inspection');
  const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(128*1024);let total=0,count;
  while((count=fs.readSync(fd,buffer,0,buffer.length,null))){total+=count;need(total<=asset.size,'Public ZIP grew');hash.update(buffer.subarray(0,count));}
  need(total===asset.size&&hash.digest('hex')===asset.sha256,'Public ZIP bytes differ from inspected receipt');
  // The fixed reader inherits this same held occurrence; no artifact path, code,
  // installed metadata or caller-asserted fingerprint supplies the build identity.
  const bytes=execFileSync('python3',['-I','-B',path.join(__dirname,reader)],{stdio:['ignore','pipe','pipe',fd],timeout:120000,maxBuffer:1024*1024});
  need(stamp(fs.fstatSync(fd))===stamp(stat)&&stamp(fs.lstatSync(file))===stamp(stat)&&fs.realpathSync(file)===file,'Public ZIP changed during identity inspection');
  return {asset,bytes};
 }finally{fs.closeSync(fd);}
}
function readPublicMacZip(built,receipt,packageName,reader){
 const name=receipt.assets.find(row=>row.name.endsWith('.zip'))?.name;
 if(process.platform==='darwin'&&typeof built?.directory==='string'&&path.isAbsolute(built.directory)&&typeof name==='string'&&path.basename(name)===name&&fs.existsSync(path.join(path.dirname(built.directory),'allocation-owner.json'))) {
  return require('./package-output-use.cjs').withReadSync(path.join(built.directory,name),'public-cohort-zip-input',()=>readPublicMacZipInput(built,receipt,packageName,reader));
 }
 return readPublicMacZipInput(built,receipt,packageName,reader);
}
function publicBuildIdentity(built,receipt){
 const {asset,bytes}=readPublicMacZip(built,receipt,'desktop-app','read-public-release-build-info.py');
  const info=JSON.parse(bytes.toString('utf8')),seen=new Set();
  need(info.gitCommit===receipt.sourceCommit&&info.version===receipt.version&&info.dirty===false&&/^[a-f0-9]{64}$/.test(info.fingerprint)&&Array.isArray(info.files)&&info.files.length>0&&info.files.length<=50000,'Actual public source/version/build manifest differs');
  for(const row of info.files){need(row&&typeof row.path==='string'&&row.path.length>0&&row.path.length<=2048&&!seen.has(row.path)&&/^[a-f0-9]{64}$/.test(row.sha256)&&Number.isSafeInteger(row.bytes)&&row.bytes>=0,'Actual public runtime file identity required');seen.add(row.path);}
  need(computeBuildIdentity(info).fingerprint===info.fingerprint&&info.buildId===info.fingerprint.slice(0,12),'Public build manifest identity differs');
  return Object.freeze({zipName:asset.name,zipBytes:asset.size,zipSha256:asset.sha256,buildInfoSha256:digest(bytes),buildFingerprint:info.fingerprint});
}
function publicMacHostIdentity(built,receipt){
 const {asset,bytes}=readPublicMacZip(built,receipt,'host-app','read-public-release-host-info.py'),info=JSON.parse(bytes.toString('utf8'));
 const entrySchema=require(info.entry?.kind==='aglit-customer-controller-entry-v2'?'./customer-controller-entry-v2.schema.json':'./customer-controller-entry.schema.json');
 need(fields(info.entry,entrySchema)&&info.entry.hostUpdateProtocol===receipt.hostUpdateProtocol&&info.entry.sourceCommit===receipt.sourceCommit&&info.entry.version===receipt.version&&info.version===receipt.version&&['ai.aglit.desktop','ai.aglit.customer-host'].includes(info.bundleId),'Exact public signed Host source/version required');
 const expected=['Contents/MacOS/Aglit AI','Contents/Resources/app.asar','Contents/Resources/customer-host-entry.json','Contents/Info.plist','Contents/_CodeSignature/CodeResources'];
 need(Array.isArray(info.files)&&info.files.length===5&&JSON.stringify(info.files.map(row=>row.path))===JSON.stringify(expected)&&info.files.every(row=>Object.keys(row).sort().join(',')==='bytes,path,sha256'&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=1024**3&&/^[a-f0-9]{64}$/.test(row.sha256)),'Exact public Host byte manifest required');
 return Object.freeze({kind:'aglit-public-mac-host-build-v1',sourceCommit:receipt.sourceCommit,version:receipt.version,bundleId:info.bundleId,files:info.files,zipName:asset.name,zipBytes:asset.size,zipSha256:asset.sha256});
}
function macPhysicalHostCommand(device,connection,publicHost){
 need(connection&&connection.physicalHost===(device.rolloutHostDns||device.dns)&&typeof connection.physicalHostSshUser==='string'&&/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/.test(connection.physicalHostSshUser)&&/^[A-Za-z0-9][A-Za-z0-9.-]{0,253}$/.test(connection.physicalHost),'Explicit original physical Mac SSH binding required');
 need(typeof device.vmName==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(device.vmName)&&!['.','..'].includes(device.vmName),'Original registered Mac VM required');
 const source=fs.readFileSync(path.join(__dirname,'read-original-mac-host-release.py'),'utf8');
 const data=Buffer.from(JSON.stringify({deviceId:device.deviceId,fingerprint:device.deviceIdentity.publicKeyFingerprint,vmName:device.vmName,publicHost})).toString('base64');
 // Managed physical hosts already carry user-space Python. Calling Apple's
 // stub first opens a developer-tools installer on hosts without Command Line Tools.
 const python='if [ -x "$HOME/.local/bin/python3" ]; then aglit_python="$HOME/.local/bin/python3"; '+
  'elif [ -x /usr/bin/python3 ] && /usr/bin/xcode-select -p >/dev/null 2>&1; then aglit_python=/usr/bin/python3; '+
  'else printf "%s\\n" "Existing native Python unavailable" >&2; exit 1; fi; exec "$aglit_python" -I -B -c ';
 return ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','IdentitiesOnly=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4',connection.physicalHostSshUser+'@'+connection.physicalHost,python+quote(source)+' '+quote(data)];
}
function readMacPhysicalHost(device,connection,publicHost){
 let result;try{result=JSON.parse(execFileSync('ssh',macPhysicalHostCommand(device,connection,publicHost),{encoding:'utf8',timeout:180000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));}catch{throw Error('Required '+device.deviceName+' original physical Mac Host proof failed/unavailable; preserve its native owner');}const identity=result.identity;
 need(identity?.kind==='aglit-original-mac-host-release-v1'&&identity.uid>0&&identity.pid>1&&identity.deviceId===device.deviceId&&identity.deviceFingerprint===device.deviceIdentity.publicKeyFingerprint&&identity.sourceCommit===publicHost.sourceCommit&&identity.version===publicHost.version&&/^[a-f0-9]{64}$/.test(identity.birthDigest)&&Number.isSafeInteger(result.observedAt),'Actual original physical Mac Host proof differs');
 need(publicHost.files.every(row=>identity.files?.[row.path]===row.sha256),'Actual physical Host differs from the inspected public ZIP');return result;
}

async function waitMacPhysicalHost(device,connection,publicHost){
 macPhysicalHostCommand(device,connection,publicHost); // Invalid original transport fails before waiting.
 const deadline=Date.now()+10*60000;
 while(true){
  try{return readMacPhysicalHost(device,connection,publicHost);}
  catch(error){if(Date.now()>=deadline)throw error;}
  // Publication precedes the client's five-minute poll. A failed observation
  // never counts as adoption; only a complete exact public-byte proof returns.
  await new Promise(resolve=>setTimeout(resolve,15000));
 }
}

function verificationConfigFile(env=process.env,home=require('node:os').homedir()){
 const file=env.AGLIT_PACKAGE_VERIFICATION_CONFIG??env.AGLIT_PIPELINE_RUNNER_CONFIG??path.join(home,'.aglit-ai','package-cd','verification.json');
 need(typeof file==='string'&&path.isAbsolute(file),'Absolute private operator connection config required');return file;
}
function privateJson(file){
 const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>0&&s.size<=1048576&&fs.realpathSync(file)===path.resolve(file),'Bounded original operator file required');
 if(process.platform!=='win32')need(s.uid===process.getuid()&&!(s.mode&0o077),'Private original operator file required');
 const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode].join(':');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
 try{need(stamp(fs.fstatSync(fd))===stamp(s),'Operator file changed before read');const bytes=fs.readFileSync(fd);need(bytes.length===s.size&&stamp(fs.fstatSync(fd))===stamp(s)&&stamp(fs.lstatSync(file))===stamp(s)&&fs.realpathSync(file)===path.resolve(file),'Operator file changed during read');return JSON.parse(bytes.toString('utf8'));}finally{fs.closeSync(fd);}
}
function guestCommand(device,connection,program){
 need(connection&&connection.physicalHost===(device.rolloutHostDns||device.dns),'Original physical host binding required: '+device.deviceName);
 need(typeof connection.nodeExecutable==='string'&&/^\/[A-Za-z0-9/._ -]+$/.test(connection.nodeExecutable),'Existing guest Node executable required');
 const user=value=>typeof value==='string'&&/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/.test(value);
 const host=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9.-]{0,253}$/.test(value);
 let command='env ELECTRON_RUN_AS_NODE=1 '+quote(connection.nodeExecutable)+' -e '+quote('eval(Buffer.from('+JSON.stringify(Buffer.from(program).toString('base64'))+',"base64").toString())');
 let destination;
 if(connection.transport==='tart'){
  need(connection.vmName===device.vmName&&/^[A-Za-z0-9._-]{1,128}$/.test(connection.vmName),'Original registered Tart VM required');
  const physicalUser=connection.physicalHostSshUser??connection.sshUser;
  need(user(physicalUser)&&host(connection.physicalHost),'Explicit original physical-host SSH user required');
  // Resolve only this registered VM on its original physical host. Never boot it.
  const code="import ipaddress,shutil,subprocess,sys\ntart=shutil.which('tart')\nif not tart: raise SystemExit('Registered Tart executable unavailable')\nr=subprocess.run([tart,'ip',sys.argv[1]],capture_output=True,text=True,timeout=8,check=True)\na=ipaddress.ip_address(r.stdout.strip())\nif a.version!=4 or not a.is_private: raise SystemExit('Registered guest address unavailable')\nraise SystemExit(subprocess.run(['ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10',sys.argv[2]+'@'+str(a),'/bin/sh -lc '+sys.argv[3]],timeout=1080).returncode)";
  need(user(connection.guestSshUser??'admin'),'Existing guest SSH user required');
  command='PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" python3 -c '+quote(code)+' '+quote(connection.vmName)+' '+quote(connection.guestSshUser??'admin')+' '+quote(quote(command));
  destination=physicalUser+'@'+connection.physicalHost;
 }else{
  need(['ssh','local'].includes(connection.transport)&&connection.guestDns===device.dns&&host(connection.guestDns)&&user(connection.sshUser),'Existing registered guest SSH connection required');
  destination=connection.sshUser+'@'+connection.guestDns;
 }
 return ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4',destination,command];
}
// Fixed installed Host handoff on the original registered physical Windows
// host. The signed/accepted-unsigned Host owns DPAPI/VBox/provider authority;
// SSH carries a closed public selector only, never a token or tool command.
function windowsHostCommand(device,connection,selector){
 const local=connection?.transport==='windows-host-local';
 need(connection&&(local||connection.transport==='windows-host')&&connection.physicalHost===(device.rolloutHostDns||device.dns)&&/^[A-Za-z0-9][A-Za-z0-9.-]{0,253}$/.test(connection.physicalHost)&&typeof connection.physicalHostSshUser==='string'&&/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/.test(connection.physicalHostSshUser),'Existing original Windows physical-host binding required');
 if(Object.hasOwn(connection,'authentication'))need(!local&&fields(connection,require('./package-windows-password-host-verification.schema.json')),'Closed original Windows password connection required');
 if(local)need(process.platform==='win32'&&fields(connection,require('./package-windows-local-host-verification.schema.json')),'Closed original local Windows connection required');
 const encoded=Buffer.from(JSON.stringify(selector)).toString('base64url');
 const source=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
__LOCAL_GUARD__
$exe=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Aglit AI\Aglit AI.exe'
$i=Get-Item -LiteralPath $exe -Force;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Installed native Host required'}
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$exe;$start.Arguments='--aglit-public-release-check=__SELECTOR__';$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Threading.Tasks;
public static class AglitReleaseClientOutput { public static async Task<string> Read(StreamReader source,int maximum){var result=new StringBuilder();var buffer=new char[4096];int count;while((count=await source.ReadAsync(buffer,0,buffer.Length))>0){if(result.Length+count>maximum)throw new InvalidOperationException("Bounded release result required");result.Append(buffer,0,count);}return result.ToString();}}
'@
$p=[Diagnostics.Process]::new();$p.StartInfo=$start
try{if(!$p.Start()){throw 'Actual release client required'};$output=[AglitReleaseClientOutput]::Read($p.StandardOutput,1048576);$errors=[AglitReleaseClientOutput]::Read($p.StandardError,1024)
if(!$p.WaitForExit(780000)){throw 'Original release client unresolved; preserve its owner and intent'}
if($p.ExitCode -ne 0-or !$output.Wait(2000)-or !$errors.Wait(2000)-or $errors.Result.Length -gt 0){throw 'Original native verification unavailable'}
[Console]::Write($output.Result)
}finally{if($p.HasExited){$p.Dispose()}}
`.replace('__SELECTOR__',encoded).replace('__LOCAL_GUARD__',local?String.raw`$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if($identity.User.Value -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or ($identity.Name.Split('\')[-1]) -ine '${connection.physicalHostSshUser}'){throw 'Original local runtime account required'}
$local=@(Get-NetIPAddress -ErrorAction Stop|ForEach-Object {$_.IPAddress})
$assigned=@([Net.Dns]::GetHostAddresses('${connection.physicalHost}')|ForEach-Object {$_.IPAddressToString})
if(!@($assigned|Where-Object {$local -contains $_}).Count){throw 'Original registered physical Windows host required'}
`:'');
 if(local)return ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')];
 return ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4',connection.physicalHostSshUser+'@'+connection.physicalHost,'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(source,'utf16le').toString('base64')];
}
function windowsHostInvocation(device,connection,selector){
 const args=windowsHostCommand(device,connection,selector);
 if(connection.transport!=='windows-host-local')return {file:'ssh',args};
 const systemRoot=process.env.SystemRoot;
 need(typeof systemRoot==='string'&&/^[A-Za-z]:\\[^\r\n\x00]+$/.test(systemRoot),'Native Windows system directory required');
 return {file:path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),args};
}
async function main(argv=process.argv.slice(2)){
 const options={};for(let i=0;i<argv.length;i+=2){need(['--package','--channel','--build-receipt'].includes(argv[i])&&!Object.hasOwn(options,argv[i])&&argv[i+1],'Use --package desktop-app|host-app --channel canary|stable --build-receipt <saved package receipt>');options[argv[i]]=argv[i+1];}
 const packageName=options['--package'],channel=options['--channel'];need(path.isAbsolute(options['--build-receipt']??''),'Absolute saved build receipt required');
 const built=privateJson(options['--build-receipt']),registry=JSON.parse(fs.readFileSync(path.join(root,'packages/pipeline-app/data/managed-device-registry.json'),'utf8')),devices=selection(packageName,channel,built,registry);
 let receipt;
 if(packageName==='desktop-app') {
  receipt=admitPublic(packageName,built,await require('./npm-runtime-readiness.cjs').publishedInspection(built.platform,channel));
 } else {
 const repository=publicReleaseUrl(packageName,'https://github.com/Aglit-AI/'+packageName+'-release'+(channel==='canary'?'-canary':''));
 const response=await fetch(repository+'/releases/download/v'+built.version+'/github-release-'+built.platform+'.json',{signal:AbortSignal.timeout(30000)});need(response.ok,'Exact public platform receipt unavailable ('+response.status+')');
 const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;need(size<=65536,'Bounded public receipt required');chunks.push(Buffer.from(chunk));}receipt=admitPublic(packageName,built,JSON.parse(Buffer.concat(chunks).toString('utf8')));
 }
 const receiptSha256=digest(JSON.stringify(receipt));
 const publicBuild=built.platform==='mac'?(packageName==='host-app'?publicMacHostIdentity(built,receipt):publicBuildIdentity(built,receipt)):undefined;
 const config=privateJson(verificationConfigFile());
 const results=[];
 for(const device of devices){
  if(built.platform==='win'){
  const selector={kind:'aglit-public-release-check-v1',package:packageName,channel,sourceCommit:built.source,version:built.version,receiptSha256,deviceId:device.deviceId,deviceFingerprint:device.deviceIdentity.publicKeyFingerprint};
  let result;try{const connection=config.devices?.[device.deviceId],command=windowsHostInvocation(device,connection,selector);result=JSON.parse(connection.authentication==='maintained-password'?await require('./windows-host-password-transport.cjs').verify({device,connection,selector}):execFileSync(command.file,command.args,{encoding:'utf8',timeout:1320000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));}catch{throw Error('Required '+device.deviceName+' native Windows verification failed/unavailable/unresolved; preserve the original Host intent and chat');}
  need(result.kind==='aglit-windows-managed-public-release-proof-v1'&&completeManagedPublicReleaseToolsProof(result.guest,'win32')&&JSON.stringify(result.selector)===JSON.stringify(selector)&&result.guest?.deviceId===selector.deviceId&&result.guest?.deviceFingerprint===selector.deviceFingerprint&&result.guest?.runtime&&result.artifact?.receipt&&JSON.stringify(parseReceipt(result.artifact.receipt))===JSON.stringify(receipt)&&result.host?.pid>1&&/^[a-f0-9]{64}$/.test(result.host.birthDigest),'Actual original Windows/public artifact proof differs');
  const zip=receipt.assets.find(asset=>asset.name.endsWith('.zip')),guestBuild=result.guest.publicBuild;
  need(zip&&result.guest.receiptSha256===receiptSha256&&result.guest.package===packageName&&result.guest.channel===channel&&guestBuild?.zipName===zip.name&&guestBuild.zipBytes===zip.size&&guestBuild.zipSha256===zip.sha256,'Managed tools proof differs from the selected public package');
  if(packageName==='desktop-app')need(guestBuild.buildFingerprint===result.artifact.buildFingerprint&&guestBuild.buildInfoSha256===result.artifact.buildInfoSha256,'Managed tool/public Desktop byte identity differs');
  else need(guestBuild.kind==='aglit-public-windows-host-build-v1'&&guestBuild.sourceCommit===built.source&&guestBuild.version===built.version&&['executableSha256','asarSha256','entrySha256'].every(key=>guestBuild.hostFiles?.[key]===result.artifact.hostFiles?.[key]&&/^[a-f0-9]{64}$/.test(guestBuild.hostFiles[key])),'Managed tool/public Host byte identity differs');
  if(packageName==='desktop-app')need(result.guest.runtime.sourceCommit===built.source&&result.guest.runtime.version===built.version&&result.guest.runtime.buildFingerprint===result.artifact.buildFingerprint,'Actual Windows Desktop adoption differs');
  else need(result.host.sourceCommit===built.source&&result.host.version===built.version,'Actual Windows Host adoption differs');
  results.push(result);continue;
 }
 const connection=config.devices?.[device.deviceId];
 const hostBefore=packageName==='host-app'?await waitMacPhysicalHost(device,connection,publicBuild):undefined;
 const input={package:packageName,channel,source:built.source,version:built.version,receiptSha256,publicBuild,deviceId:device.deviceId,fingerprint:device.deviceIdentity.publicKeyFingerprint};
  const program=managedPublicReleaseToolsProgram(input);
  let result;try{
   if(connection?.transport==='local'){
    need(device.deviceId==='6274c588cc041450'&&connection.guestDns===device.dns&&connection.physicalHost===(device.rolloutHostDns||device.dns),'Original local Agle binding required');result=await verifyManagedMac(input);
   }else result=JSON.parse(execFileSync('ssh',guestCommand(device,connection,program),{encoding:'utf8',timeout:1140000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));
  }catch{throw Error('Required '+device.deviceName+' verification failed/offline/unresolved; preserve original guest proof, session and terminal');}
  need(completeManagedMacProof(result)&&result.deviceId===device.deviceId&&result.receiptSha256===receiptSha256&&JSON.stringify(result.publicBuild)===JSON.stringify(publicBuild)&&/^[a-f0-9]{64}$/.test(result.computerInventorySha256),'Actual cohort proof differs');
  if(packageName==='desktop-app'){
   if(!('buildFingerprint' in publicBuild))throw Error('Actual public Desktop fingerprint required');
   need(result.runtime?.sourceCommit===built.source&&result.runtime?.version===built.version&&result.runtime?.buildFingerprint===publicBuild.buildFingerprint,'Actual Desktop adoption differs');results.push(result);
  }else{
   const hostAfter=readMacPhysicalHost(device,connection,publicBuild);
   need(JSON.stringify(hostBefore.identity)===JSON.stringify(hostAfter.identity),'Original physical Host changed during guest tool verification');
   need(result.runtime?.pid>1&&/^[a-f0-9]{40}$/.test(result.runtime.sourceCommit)&&/^[a-f0-9]{64}$/.test(result.runtime.buildFingerprint),'Separate original guest identity required');
   results.push({kind:'aglit-mac-host-public-release-proof-v1',host:hostBefore,hostReobservedAt:hostAfter.observedAt,guest:result});
  }
 }
 const output=path.join(root,'.deploy-state',packageName+'-'+channel+'-verification.json');fs.mkdirSync(path.dirname(output),{recursive:true});
 need(!fs.lstatSync(path.dirname(output)).isSymbolicLink(),'Original package evidence directory required');if(fs.existsSync(output))privateJson(output);
 const temporary=output+'.'+crypto.randomUUID(),fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);
 try{fs.writeFileSync(fd,JSON.stringify({kind:'aglit-public-release-cohort-v1',package:packageName,channel,receipt,receiptSha256,completedAt:Date.now(),devices:results})+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temporary,output);console.log('Verified '+devices.map(d=>d.deviceName).join(', ')+': '+output);
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={managedMacSuite,managedMacChecks,completeManagedMacProof,selection,admitPublic,publicBuildIdentity,publicMacHostIdentity,macPhysicalHostCommand,readMacPhysicalHost,waitMacPhysicalHost,verificationConfigFile,guestCommand,windowsHostCommand,windowsHostInvocation,verifyManagedMac,main};
