'use strict';
// Explicit existing-password transport only. No enrollment, installation or trust changes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const {fields}=require('./github-package-contract.cjs');
const root=path.resolve(__dirname,'../..'),schema=require('./package-windows-password-host-verification.schema.json');
const reference='scripts/vm/windows/README.md',reviewed='908ec796c12eb75d039fb2fc3830855a794f1892';
const need=value=>{if(!value)throw Error('Original Windows password verification transport unavailable');};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const psq=s=>"'"+s.replace(/'/g,"''")+"'";
const stamp=s=>[s.dev,s.ino,s.mode,s.size,s.mtimeMs,s.ctimeMs,s.nlink].join(':');
function held(file,maximum){
 const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.size>0&&before.size<=maximum&&fs.realpathSync(file).toLowerCase()===path.resolve(file).toLowerCase());
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{need(stamp(fs.fstatSync(fd))===stamp(before));const bytes=fs.readFileSync(fd);need(bytes.length===before.size);return {bytes,check(){need(stamp(fs.fstatSync(fd))===stamp(before)&&stamp(fs.lstatSync(file))===stamp(before)&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());},close(){fs.closeSync(fd);}};}catch(error){fs.closeSync(fd);throw error;}
}
function environment(){
 const env={...process.env};for(const key of Object.keys(env))if(/^GIT_/i.test(key)||/^SSH_ASKPASS/i.test(key)||key==='SSH_AUTH_SOCK')delete env[key];
 return {...env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'};
}
function powershell(){const system=process.env.SystemRoot;need(typeof system==='string'&&/^[A-Za-z]:\\[^\x00\r\n]+$/.test(system));return path.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe');}
function native(script){
 return execFileSync(powershell(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from("$ErrorActionPreference='Stop';$env:PSModulePath=Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/Modules';"+script,'utf16le').toString('base64')],{encoding:'utf8',env:environment(),timeout:20000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],windowsHide:true}).trim();
}
function git(file,args,maximum=65536){return execFileSync(file,['--no-optional-locks','--no-replace-objects','-c','core.fsmonitor=false','-C',root,...args],{env:environment(),timeout:10000,maxBuffer:maximum,stdio:['ignore','pipe','pipe'],windowsHide:true});}
function credentialIdentity(file,source){
 const oid=git(file,['rev-parse',source+':'+reference]).toString('ascii').trim(),old=git(file,['rev-parse',reviewed+':'+reference]).toString('ascii').trim();need(/^[a-f0-9]{40}$/.test(oid)&&oid===old);
 let current,original;
 try{current=git(file,['cat-file','blob',oid]);original=git(file,['cat-file','blob',old]);need(current.length>0&&current.length<=65536&&current.equals(original));const header=Buffer.from('blob '+current.length+'\0');need(crypto.createHash('sha1').update(header).update(current).digest('hex')===oid&&git(file,['rev-parse','HEAD']).toString('ascii').trim()===source);return {credentialOid:oid,credentialSha256:sha(current)};}
 finally{current?.fill(0);original?.fill(0);}
}
function checkedConnection(device,connection){
 need(process.platform==='win32'&&fields(connection,schema)&&connection.physicalHost===(device.rolloutHostDns||device.dns));
 const registry=JSON.parse(fs.readFileSync(path.join(root,'packages/pipeline-app/data/managed-device-registry.json'),'utf8'));
 const rows=registry.filter(row=>row.deviceId===device.deviceId&&row.platform==='win'&&row.rolloutEnabled===true);
 need(rows.length===1&&JSON.stringify(rows[0])===JSON.stringify(device));
}
async function transport(device,connection,args){
 checkedConnection(device,connection);
 need(process.execArgv.length===0&&process.argv[1]===path.join(root,'scripts/deploy/verify-package-release-cohort.cjs')&&process.argv.length===8);
 const holds=[];
 try{
  const gitFile=fs.realpathSync(execFileSync(path.join(process.env.SystemRoot,'System32/where.exe'),['git.exe'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe'],windowsHide:true}).trim().split(/\r?\n/)[0]);need(path.isAbsolute(gitFile)&&gitFile.toLowerCase().endsWith('.exe'));
  const gitHeld=held(gitFile,16*1024**2);holds.push(gitHeld);const source=git(gitFile,['rev-parse','HEAD']).toString('ascii').trim();need(/^[a-f0-9]{40}$/.test(source));
  const sourceFiles=['scripts/deploy/windows-host-password-transport.cjs','scripts/deploy/windows-host-askpass.cs','scripts/deploy/verify-package-release-cohort.cjs','scripts/deploy/package-windows-password-host-verification.schema.json','packages/pipeline-app/data/managed-device-registry.json'];
  for(const relative of sourceFiles){const value=held(path.join(root,relative),1024**2);holds.push(value);need(value.bytes.equals(git(gitFile,['show',source+':'+relative],1024**2)));}
  const identity=credentialIdentity(gitFile,source),operation=crypto.randomUUID();
  const info=JSON.parse(native(`$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$base=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AglitReleaseVerification';function Private($d){$a=Get-Acl -LiteralPath $d;if(!$a.AreAccessRulesProtected-or $a.Owner-ne $sid.Translate([Security.Principal.NTAccount]).Value-or @($a.Access|Where-Object {$_.AccessControlType-ne 'Allow'-or $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value-notin @($sid.Value,'S-1-5-18')-or ($_.FileSystemRights-band [Security.AccessControl.FileSystemRights]::FullControl)-ne [Security.AccessControl.FileSystemRights]::FullControl}).Count-ne 0){throw 'Private verification directory required'}};function NewPrivate($d){$a=[Security.AccessControl.DirectorySecurity]::new();$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false);foreach($s in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($s,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))};[IO.Directory]::CreateDirectory($d)|Out-Null;Set-Acl -LiteralPath $d -AclObject $a;Private $d};if(Test-Path -LiteralPath $base){Private $base}else{NewPrivate $base};$d=Join-Path $base '${operation}';if(Test-Path -LiteralPath $d){throw 'Fresh operation required'};NewPrivate $d;$p=[Diagnostics.Process]::GetProcessById(${process.pid});@{directory=$d;birth=$p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString();sid=$sid.Value;profile=[Environment]::GetFolderPath('UserProfile')}|ConvertTo-Json -Compress`));
  need(Object.keys(info).sort().join(',')==='birth,directory,profile,sid'&&/^[0-9]+$/.test(info.birth)&&/^S-1-5-21-(?:\d+-){3}\d+$/.test(info.sid)&&fs.realpathSync(info.directory)===info.directory&&path.basename(info.directory)===operation);
  const ssh=fs.realpathSync(path.join(process.env.SystemRoot,'System32/OpenSSH/ssh.exe')),sshHeld=held(ssh,16*1024**2);holds.push(sshHeld);
  const knownHosts=fs.realpathSync(path.join(info.profile,'.ssh/known_hosts')),known=held(knownHosts,1024**2);holds.push(known);
  // OpenSSH reparses -o filenames; unsupported token/expansion characters deny.
  const knownArgument=knownHosts.replaceAll('\\','/');need(/^[A-Za-z]:\/[A-Za-z0-9._/-]+$/.test(knownArgument));
  need(args[0]==='-o'&&args[1]==='BatchMode=yes'&&args.at(-2)===connection.physicalHostSshUser+'@'+connection.physicalHost);
  const sshArgs=['-F','none','-o','BatchMode=no','-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','-o','KbdInteractiveAuthentication=no','-o','PasswordAuthentication=yes','-o','NumberOfPasswordPrompts=1','-o','CanonicalizeHostname=no','-o','ProxyCommand=none','-o','ProxyJump=none','-o','UpdateHostKeys=no','-o','VerifyHostKeyDNS=no','-o','GlobalKnownHostsFile=none','-o','UserKnownHostsFile='+knownArgument,...args.slice(2)];
  const controller=held(fs.realpathSync(process.execPath),128*1024**2);holds.push(controller);
  const fixedFiles=[gitFile,...sourceFiles.map(relative=>path.join(root,relative)),ssh,knownHosts,fs.realpathSync(process.execPath)];
  const descriptor={kind:'aglit-windows-host-password-v1',root,source,sid:info.sid,controllerPid:String(process.pid),controllerBirth:info.birth,controllerImage:process.execPath,controllerArgs:[process.execPath,...process.execArgv,...process.argv.slice(1)],ssh,sshSha256:sha(sshHeld.bytes),sshArgs:[ssh,...sshArgs],prompt:connection.physicalHostSshUser+'@'+connection.physicalHost+"'s password: ",git:gitFile,gitSha256:sha(gitHeld.bytes),heldFiles:fixedFiles.map((file,index)=>({path:file,sha256:sha(holds[index].bytes),maximum:index===fixedFiles.length-1?128*1024**2:16*1024**2})),...identity};
  const encoded=Buffer.from(JSON.stringify(descriptor)),descriptorFile=path.join(info.directory,'connection.json');fs.writeFileSync(descriptorFile,encoded,{flag:'wx',mode:0o600});
  const template=holds[2].bytes.toString('utf8');need(template.split('__AGLIT_DESCRIPTOR_SHA256__').length===2);
  const compiledSource=path.join(info.directory,'askpass.cs'),exe=path.join(info.directory,'askpass.exe');fs.writeFileSync(compiledSource,template.replace('__AGLIT_DESCRIPTOR_SHA256__',sha(encoded)),{flag:'wx',mode:0o600});
  native(`Add-Type -Path ${psq(compiledSource)} -OutputAssembly ${psq(exe)} -OutputType WindowsApplication -ReferencedAssemblies @('System.dll','System.Core.dll','System.Management.dll','System.Web.Extensions.dll')`);
  for(const file of [descriptorFile,exe])holds.push(held(file,1024**2));for(const value of holds)value.check();need(git(gitFile,['rev-parse','HEAD']).toString('ascii').trim()===source);
  const result=await new Promise((resolve,reject)=>{
   let output='',errors='',failure;const child=spawn(exe,['--transport'],{env:environment(),cwd:root,stdio:['ignore','pipe','pipe'],windowsHide:true});
   // The fixed native owner enforces the deadline, owns a kill-on-close Job,
   // and observes its SSH/askpass/Git descendants closed before it returns.
   for(const [stream,error]of [[child.stdout,false],[child.stderr,true]]){stream.setEncoding('utf8');stream.on('data',part=>{const value=error?errors:output,maximum=error?4096:1048576;if(Buffer.byteLength(value)+Buffer.byteLength(part)>maximum)failure=Error('Bounded Windows verification result required');else if(error)errors+=part;else output+=part;});}
   child.once('error',()=>{failure=Error('Original Windows verification unavailable');});child.once('close',(code,signal)=>{failure||code!==0||signal?reject(failure||Error('Original Windows verification unavailable')):resolve(output);});
  });
  for(const value of holds)value.check();need(git(gitFile,['rev-parse','HEAD']).toString('ascii').trim()===source);return result;
 }finally{for(const value of holds.reverse())value.close();}
}
async function verify(options){
 need(options&&Object.getPrototypeOf(options)===Object.prototype&&Object.keys(options).sort().join(',')==='connection,device,selector');
 const {device,connection,selector}=options,args=require('./verify-package-release-cohort.cjs').windowsHostCommand(device,connection,selector);return transport(device,connection,args);
}
module.exports={verify};
