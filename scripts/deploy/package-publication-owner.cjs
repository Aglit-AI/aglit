'use strict';
// The parent remains asynchronous while the fixed, synchronous GitHub writer runs.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,spawnSync,execFileSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs'),schema=require('./package-publication-owner.schema.json');
const ROOT=path.resolve(__dirname,'../..'),HEX=/^[a-f0-9]{64}$/,LIVE=new Set(['active','held','closed']);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),json=value=>Buffer.from(JSON.stringify(value)+'\n');
const need=(value,code='package-publication-owner-denied')=>{if(!value)throw Error(code);};
const closed=(value,keys)=>need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(','));
function canonical(file){files.canonical(file);need(typeof file==='string'&&file.length<=4096&&!/[\x00-\x1f\x7f]/.test(file));return file;}
function held(file,configuration=false){
 const protectedConfiguration=process.platform==='win32'&&configuration===true;
 canonical(file);files.directory(path.dirname(file),!protectedConfiguration);const before=fs.lstatSync(file,{bigint:true}),stamp=s=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
 need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size>0n&&before.size<=65536n&&(process.platform==='win32'||before.uid===BigInt(process.getuid())&&!(before.mode&0o077n)));
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{need(stamp(fs.fstatSync(fd,{bigint:true}))===stamp(before));let bytes;
  if(process.platform==='win32')bytes=protectedConfiguration?require('./customer-controller-windows-custody.cjs').heldProtectedWindowsFileBytes(file,65536):require('./pipeline-windows-private.cjs').heldPrivateBytes(file,65536);
  else{const value=Buffer.alloc(Number(before.size)+1);let at=0;while(at<value.length){const n=fs.readSync(fd,value,at,value.length-at,at);if(!n)break;at+=n;}need(BigInt(at)===before.size);bytes=value.subarray(0,at);}
  need(BigInt(bytes.length)===before.size&&stamp(fs.fstatSync(fd,{bigint:true}))===stamp(before)&&stamp(fs.lstatSync(file,{bigint:true}))===stamp(before));return{bytes,sha256:files.hash(bytes),stamp:stamp(before)};
 }finally{fs.closeSync(fd);}
}
function unchanged(file,expected,configuration=false){const actual=held(file,configuration);need(actual.stamp===expected.stamp&&actual.bytes.equals(expected.bytes));}
function nativeWindowsEnvironment(){
 const system='C:\\Windows',env={SystemRoot:system,WINDIR:system,PATH:system+'\\System32',PSModulePath:system+'\\System32\\WindowsPowerShell\\v1.0\\Modules'};
 need(process.env.SystemRoot===undefined||process.env.SystemRoot.toLowerCase()===system.toLowerCase());
 for(const key of ['TEMP','TMP'])if(process.env[key])env[key]=canonical(process.env[key]);return env;
}
function processIdentity(pid){
 need(Number.isSafeInteger(pid)&&pid>1);
 if(process.platform==='darwin'){
  const output=execFileSync('/bin/ps',['-p',String(pid),'-o','ppid=,lstart='],{encoding:'utf8',timeout:5000,maxBuffer:4096,stdio:['ignore','pipe','ignore']}).trim();
  const match=/^(\d+)\s+([A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4})$/.exec(output);need(match);return{pid,parent:Number(match[1]),birth:match[2]};
 }
 need(process.platform==='win32');
 const script='$ErrorActionPreference="Stop";$p=Get-CimInstance Win32_Process -Filter "ProcessId='+pid+'";if(!$p){exit 1};[Console]::Write(($p|ForEach-Object {@{pid=[int]$_.ProcessId;parent=[int]$_.ParentProcessId;birth=$_.CreationDate.ToUniversalTime().ToString("o")}}|ConvertTo-Json -Compress))';
 const value=JSON.parse(execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{env:nativeWindowsEnvironment(),encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:4096,stdio:['ignore','pipe','ignore']}));
 closed(value,['pid','parent','birth']);need(value.pid===pid&&Number.isSafeInteger(value.parent)&&typeof value.birth==='string'&&value.birth.length<=96);return value;
}
function assertOwnerAncestor(owner){
 const current=assertPublicationAncestor(owner.pid);need(current.birth===owner.birth);
}
function assertPublicationAncestor(pid){
 need(Number.isSafeInteger(pid)&&pid>1);
 if(process.platform==='win32'){
  // One bounded native query keeps the async parent's heartbeat responsive.
  const script='$ErrorActionPreference="Stop";$at='+process.pid+';$rows=@();for($i=0;$i-lt16;$i++){$p=Get-CimInstance Win32_Process -Filter ("ProcessId="+$at);if(!$p){throw "ancestor"};$rows+=@(@{pid=[int]$p.ProcessId;parent=[int]$p.ParentProcessId;birth=$p.CreationDate.ToUniversalTime().ToString("o");sid=(Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid});if($at-eq'+pid+'){break};$at=[int]$p.ParentProcessId;if($at-lt2){throw "ancestor"}};[Console]::Write((ConvertTo-Json -InputObject $rows -Compress))';
  const rows=JSON.parse(execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{env:nativeWindowsEnvironment(),encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:32768,stdio:['ignore','pipe','ignore']}));
  need(Array.isArray(rows)&&rows.length>0&&rows.length<=16&&rows[0].pid===process.pid&&rows.at(-1).pid===pid);
  const visited=new Set();for(let i=0;i<rows.length;i++){const row=rows[i];closed(row,['pid','parent','birth','sid']);need(Number.isSafeInteger(row.pid)&&row.pid>1&&!visited.has(row.pid)&&Number.isSafeInteger(row.parent)&&typeof row.birth==='string'&&Number.isFinite(Date.parse(row.birth))&&typeof row.sid==='string'&&/^S-1-5-21-(?:\d+-){3}\d+$/.test(row.sid)&&row.sid===rows[0].sid);visited.add(row.pid);if(i>0)need(rows[i-1].parent===row.pid&&Date.parse(rows[i-1].birth)>=Date.parse(row.birth));}
  return rows.at(-1);
 }
 let current=processIdentity(process.pid);for(let depth=0;depth<16;depth++){
  if(current.pid===pid)return current;
  need(current.parent>1&&current.parent!==current.pid);current=processIdentity(current.parent);
 }throw Error('package-publication-owner-ancestry-unavailable');
}
function assertPublicationStageRole(pid,input){
 need(process.platform==='win32');const ancestor=assertPublicationAncestor(pid);
 const script=String.raw`$ErrorActionPreference='Stop';Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class AglitPublicationArguments {
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("shell32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CommandLineToArgvW(string text,out int count);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
 public static string[] Read(string text){if(text==null||text.Length>32767)throw new InvalidOperationException();int count;IntPtr memory=CommandLineToArgvW(text,out count);if(memory==IntPtr.Zero)throw new InvalidOperationException();try{if(count<1||count>64)throw new InvalidOperationException();string[] args=new string[count];for(int i=0;i<count;i++){args[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(memory,i*IntPtr.Size));if(args[i]==null||args[i].Length>8192)throw new InvalidOperationException();}return args;}finally{LocalFree(memory);}}
}
'@;$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}';if(!$p){throw 'stage'};[Console]::Write((@{pid=[int]$p.ProcessId;birth=$p.CreationDate.ToUniversalTime().ToString('o');sid=(Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid;executable=$p.ExecutablePath;argv=@([AglitPublicationArguments]::Read($p.CommandLine))}|ConvertTo-Json -Depth 3 -Compress))`;
 const row=JSON.parse(execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{env:nativeWindowsEnvironment(),encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:32768,stdio:['ignore','pipe','ignore']}));
 closed(row,['pid','birth','sid','executable','argv']);const native=file=>fs.realpathSync(file).toLowerCase();
 need(row.pid===pid&&row.birth===ancestor.birth&&row.sid===ancestor.sid&&native(row.executable)===native(process.execPath)&&Array.isArray(row.argv)&&row.argv.length>=3&&native(row.argv[0])===native(process.execPath)&&native(row.argv[1])===native(path.join(__dirname,'github-package-release.cjs'))&&row.argv[2]===input.package);
 const options={};for(let i=3;i<row.argv.length;i+=2){const key=row.argv[i],value=row.argv[i+1];need(['--mode','--platform','--release-dir','--source','--version','--channel','--windows-signing-policy','--resume-authority','--resume-release-id'].includes(key)&&!Object.hasOwn(options,key)&&typeof value==='string');options[key]=value;}
 const stage=JSON.parse(held(input.stageEvidence).bytes);
 need(options['--mode']==='deploy'&&options['--platform']===input.platform&&options['--release-dir']===stage.originalDirectory&&options['--source']===input.source&&options['--version']===input.version&&(options['--channel']??'stable')===input.channel&&(options['--windows-signing-policy']??'signed')===(input.receipt.windowsSigningPolicy??'signed'));
 need((options['--resume-authority']??null)===(input.resume?.authority.file??null)&&(options['--resume-release-id']??null)===(input.resume?String(input.resume.releaseId):null));
 return ancestor;
}
function binding(input){return{packageName:input.package,channel:input.channel,platform:input.platform,source:input.source,version:input.version,receiptSha256:input.receiptSha256,operationId:input.operationId};}
function parseOwner(value){
 closed(value,schema.required);need(value.kind===schema.properties.kind.const&&HEX.test(value.inputSha256)&&HEX.test(value.ownerNonce)&&Number.isSafeInteger(value.createdAt)&&value.createdAt>0);
 canonical(value.input);canonical(value.configPath);closed(value.owner,['pid','birth']);need(Number.isSafeInteger(value.owner.pid)&&value.owner.pid>1&&typeof value.owner.birth==='string'&&value.owner.birth.length>0&&value.owner.birth.length<=96);
 require('./package-publication.cjs').parsePackagePublicationRequest({action:'package-publication-claim',binding:value.binding,ownerNonce:value.ownerNonce});return value;
}
function response(value,owner){
 closed(value,['version','state','binding','expiresAt','authorized']);need(value.version===1&&LIVE.has(value.state)&&same(value.binding,owner.binding)&&Number.isSafeInteger(value.expiresAt)&&value.expiresAt>=0&&typeof value.authorized==='boolean');return value;
}
function macCredential(){
 const policy=require('./package-publication-mac-auth.schema.json'),keychain=require('../dev/deployer-secrets.cjs'),binding=policy['x-aglit-auth'].keychain;
 need(process.platform==='darwin'&&process.arch==='arm64','package-publication-mac-native-required');
 need(keychain.SERVICE===binding.service,'package-publication-mac-credential-unavailable');
 try{
  const options={project:binding.project},before=keychain.describeSecret(binding.name,options);
  const value=keychain.readSecretJson(binding.name,options);
  const after=keychain.describeSecret(binding.name,options);
  need(same(before,after));
  closed(value,['version','token']);need(value.version===1&&typeof value.token==='string'&&new RegExp(policy.$defs.credential.properties.token.pattern).test(value.token));
  return{token:value.token,custody:before};
 }catch{throw Error('package-publication-mac-credential-unavailable');}
}
async function macReady(){
 const original=macCredential();
 let result;
 try{result=await fetch('https://pipelines.aglit.ai/api/pipeline/runner',{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+original.token,'Content-Type':'application/json'},body:JSON.stringify({action:'package-publication-ready'}),signal:AbortSignal.timeout(15000)});}
 catch{throw Error('package-publication-readiness-unavailable');}
 need(same(macCredential(),original),'package-publication-mac-credential-changed');
 need(result.ok&&/^application\/json(?:\s*;|$)/i.test(result.headers.get('content-type')||''),'package-publication-readiness-denied');
 need(result.body,'package-publication-readiness-denied');const reader=result.body.getReader(),parts=[];let count=0;
 try{for(;;){const value=await reader.read();if(value.done)break;count+=value.value.length;need(count<=256,'package-publication-readiness-denied');parts.push(Buffer.from(value.value));}}
 finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
 need(Buffer.concat(parts).toString('utf8')==='{"ready":true}','package-publication-readiness-denied');
 need(same(macCredential(),original),'package-publication-mac-credential-changed');
}
function client(owner){
 const configFile=held(owner.configPath,true),config=JSON.parse(configFile.bytes);
 const explicit=Object.hasOwn(config,'commandCredentialPath')||Object.hasOwn(config,'ingressCredentialPath');
 const mac=process.platform==='darwin'&&!explicit;
 const original=mac?macCredential():null;
 if(!mac)need(typeof config.commandCredentialPath==='string'&&typeof config.ingressCredentialPath==='string');
 // Mac publication uses an independent Keychain principal with no runner or
 // ingress authority. Existing Windows native credential custody is unchanged.
 const endpoint='https://pipelines.aglit.ai/api/pipeline/runner';
 return async(action,settlement)=>{
  unchanged(owner.configPath,configFile,true);
  let role,ingress,headers;
  if(mac){
   need(owner.binding.platform==='mac','package-publication-mac-native-required');
   need(same(macCredential(),original),'package-publication-mac-credential-changed');
   headers={Authorization:'Bearer '+original.token,'Content-Type':'application/json'};
  }else{
   role=held(config.commandCredentialPath);ingress=held(config.ingressCredentialPath);
   const token=role.bytes.toString('utf8').trim(),gate=ingress.bytes.toString('utf8').trim();
   need(token.length>0&&token.length<=8192&&gate.length>0&&gate.length<=8192&&!/[\r\n]/.test(token+gate));
   headers={Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':gate,'Content-Type':'application/json'};
  }
  const body={action,binding:owner.binding,ownerNonce:owner.ownerNonce,...(settlement?{settlement}:{})};
  require('./package-publication.cjs').parsePackagePublicationRequest(body);
  let remote;
  try{remote=await fetch(endpoint,{method:'POST',redirect:'error',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});}
  catch{throw Error('package-publication-coordinator-unavailable');}
  unchanged(owner.configPath,configFile,true);
  if(mac)need(same(macCredential(),original),'package-publication-mac-credential-changed');
  else{unchanged(config.commandCredentialPath,role);unchanged(config.ingressCredentialPath,ingress);}
  need(remote.ok,'package-publication-coordinator-http-'+remote.status);
  need(/^application\/json(?:\s*;|$)/i.test(remote.headers.get('content-type')||''),'package-publication-coordinator-content-type');
  need(remote.body);const reader=remote.body.getReader(),chunks=[];let total=0;
  try{for(;;){const part=await reader.read();if(part.done)break;total+=part.value.length;need(total<=32768);chunks.push(Buffer.from(part.value));}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  if(mac)need(same(macCredential(),original),'package-publication-mac-credential-changed');
  return response(JSON.parse(Buffer.concat(chunks).toString('utf8')),owner);
 };
}
function sourceFiles(input){
 need(input.sourceRoot===ROOT);const env={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'};
 const git=args=>execFileSync('git',['--no-optional-locks','-C',ROOT,...args],{env,timeout:15000,maxBuffer:1048576,stdio:['ignore','pipe','ignore']});
 const revision=git(['rev-parse','HEAD']).toString('utf8').trim();need(/^[a-f0-9]{40}$/.test(revision));
 const names=['package-publication-owner.cjs','package-publication-owner.schema.json','package-publication-windows-owner.ps1','github-package-release.cjs','release-privacy-policy.cjs','github-release-publisher.cjs','github-release-publisher.schema.json','host-release-privacy.cjs'].concat(process.platform==='win32'?['package-release-inputs.cjs']:[]);
 if(input.resume)for(const name of require('./package-publication-windows-recovery-custody.schema.json').properties.sourceHashes.required)if(!names.includes(name))names.push(name);
 if(process.platform==='win32')require('./package-release-inputs.cjs').assertWindowsToolInputCoverage(names.map(name=>'scripts/deploy/'+name));
 const originals=names.map(name=>{const file=path.join(__dirname,name),bytes=fs.readFileSync(file);need(bytes.equals(git(['show',revision+':scripts/deploy/'+name])));return{file,bytes};});
 return()=>{need(git(['rev-parse','HEAD']).toString('utf8').trim()===revision);for(const row of originals)need(fs.readFileSync(row.file).equals(row.bytes));};
}
async function admission(inputFile){
 const original=held(inputFile),value=await require('./github-package-release.cjs').readPublicationInput(inputFile,{parent:process.ppid});
 need(value&&value.input&&typeof value.assertUnchanged==='function'&&typeof value.close==='function');
 const checkSource=sourceFiles(value.input);return{...value,original,assertCurrent(){unchanged(inputFile,original);value.assertUnchanged();checkSource();}};
}
function groupAbsent(pid){try{process.kill(-pid,0);return false;}catch(error){if(error.code!=='ESRCH')throw error;}
 const rows=execFileSync('/bin/ps',['-axo','pid=,pgid='],{encoding:'utf8',timeout:5000,maxBuffer:4*1024**2,stdio:['ignore','pipe','ignore']});
 for(const line of rows.split('\n').filter(Boolean)){const m=/^\s*(\d+)\s+(\d+)\s*$/.exec(line);need(m);if(Number(m[1])===pid||Number(m[2])===pid)return false;}return true;}
function nativePublicationFailure(stderr){
 // The frozen local publisher reports fixed guard categories. Keep only one
 // bounded publication category; discard all raw tool output and paths.
 if(typeof stderr!=='string'||Buffer.byteLength(stderr)>131072)return null;
 const reasons=[...stderr.matchAll(/^Release check: ((?:native|package)-publication-[a-z-]{1,44}|release-source-superseded)$/gm)].map(row=>row[1]);
 return reasons.length===1?reasons[0]:null;
}
async function nativeChild(mode,inputFile,authorityFile){
 need(['verify','write'].includes(mode));
 const windows=process.platform==='win32';need(windows||process.platform==='darwin');
 const command=windows?'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe':process.execPath;
 const gate=mode==='verify'?[__filename,'--verify-gate',inputFile]:[__filename,'--writer-gate',inputFile,authorityFile];
 const args=windows?['-NoLogo','-NoProfile','-NonInteractive','-File',path.join(__dirname,'package-publication-windows-owner.ps1')]:gate;
 const env={...process.env};for(const key of ['PIPELINE_RUNNER_TOKEN','PIPELINE_BUILD_TOKEN','PIPELINE_GITHUB_TOKEN','NODE_OPTIONS','NODE_PATH'])delete env[key];
 if(windows)env.PSModulePath=nativeWindowsEnvironment().PSModulePath;
 const child=spawn(command,args,{cwd:ROOT,env,windowsHide:true,detached:!windows,stdio:['pipe','pipe','pipe']});
 let count=0,overflow=false,spawnFailed=false;const chunks=[],errorChunks=[];
 const completed=new Promise(resolve=>{child.once('error',()=>{spawnFailed=true;});child.once('close',(code,signal)=>resolve({code,signal}));});
 for(const stream of [child.stdout,child.stderr]){stream.on('data',bytes=>{count+=bytes.length;if(count>131072)overflow=true;else if(stream===child.stdout)chunks.push(Buffer.from(bytes));else errorChunks.push(Buffer.from(bytes));bytes.fill(0);});stream.once('error',()=>{overflow=true;});}
 child.stdin.on('error',()=>{spawnFailed=true;});
 try{
  if(windows)child.stdin.end(JSON.stringify({ownerPid:process.pid,node:process.execPath,script:__filename,input:inputFile,authority:authorityFile??null,mode})+'\n');
  else{const native=processIdentity(child.pid);files.exclusive(path.join(path.dirname(inputFile),mode==='verify'?'publication-verification-child.json':'publication-child.json'),json({kind:'aglit-native-package-publication-child-v1',ownerPid:process.pid,nativeOwnerPid:child.pid,nativeOwnerBirth:native.birth,writerPid:child.pid,writerBirth:native.birth,platform:'darwin',group:child.pid}));child.stdin.end('run\n');}
 }catch{spawnFailed=true;child.stdin.end();}
 const result=await completed;let nativeClosed=false;
 if(windows){try{const proof=JSON.parse(Buffer.concat(chunks).toString('utf8'));closed(proof,['kind','writerPid','writerBirth','exitCode','nativeOwnerClosed']);const record=JSON.parse(held(path.join(path.dirname(inputFile),mode==='verify'?'publication-verification-child.json':'publication-child.json')).bytes);nativeClosed=proof.kind==='aglit-package-publication-windows-child-v1'&&record.ownerPid===process.pid&&record.nativeOwnerPid===child.pid&&proof.writerPid===record.writerPid&&proof.writerBirth===record.writerBirth&&proof.exitCode===result.code&&proof.nativeOwnerClosed===true;}catch{/* Unknown closure retains central ownership. */}}
 else if(Number.isSafeInteger(child.pid)&&child.pid>1){const deadline=Date.now()+5000;do{try{nativeClosed=groupAbsent(child.pid);}catch{break;}if(nativeClosed)break;await new Promise(resolve=>setTimeout(resolve,100));}while(Date.now()<deadline);}
 const stderr=Buffer.concat(errorChunks).toString('utf8'),failure=nativePublicationFailure(stderr),success=!spawnFailed&&!overflow&&result.code===0&&!result.signal;
 let summary=!success&&!overflow?require('./github-package-contract.cjs').parsePublicationFailure(stderr):null;
 if(mode==='write'&&nativeClosed&&!success){
  try{const value=JSON.parse(held(path.join(path.dirname(inputFile),'publication-writer-failure.json')).bytes);
   const contract=require('./github-package-contract.cjs'),rule=require('./package-native-publication.schema.json').$defs.writerFailure;
   closed(value,rule.required);need(value.kind===rule.properties.kind.const&&same(value.binding,binding(JSON.parse(held(inputFile).bytes)))&&contract.fields(value.writerPhase,rule.properties.writerPhase)&&contract.fields(value.assetRole,rule.properties.assetRole)&&contract.fields(value.failure,require('./github-package-release.schema.json').$defs.failure));summary=value.failure;
   process.stderr.write('Publication writer failure: '+JSON.stringify({writerPhase:value.writerPhase,assetRole:value.assetRole})+'\n');
  }catch{/* Missing or invalid diagnostics never admit a write or relax ownership. */}
 }
 // Preserve only a closed diagnostic before any coordinator settlement can fail.
 if(summary)process.stderr.write('Package release failure: '+JSON.stringify(summary)+'\n');
 for(const bytes of errorChunks)bytes.fill(0);
 return{nativeClosed,success,failure};
}
const writeActions=Object.freeze({'--authorize':'package-publication-authorize','--authorize-platform':'package-publication-authorize-platform','--latest-acquire':'package-publication-latest-acquire','--latest-release':'package-publication-latest-release'});
async function authorize(authorityFile,inputFile,action='package-publication-authorize'){
 need(Object.values(writeActions).includes(action),'package-publication-arguments-denied');
 const original=held(authorityFile),owner=parseOwner(JSON.parse(original.bytes));need(authorityFile===path.join(path.dirname(inputFile),'publication-authority.json')&&owner.input===inputFile);assertOwnerAncestor(owner.owner);
 const input=await admission(inputFile);
 try{need(input.original.sha256===owner.inputSha256&&same(binding(input.input),owner.binding));input.assertCurrent();
  const nativeFile=path.join(path.dirname(inputFile),'publication-child.json'),nativeOriginal=held(nativeFile),native=JSON.parse(nativeOriginal.bytes);closed(native,schema.$defs.child.required);
  need(native.kind===schema.$defs.child.properties.kind.const&&native.ownerPid===owner.owner.pid&&native.platform===process.platform&&Number.isSafeInteger(native.writerPid)&&native.writerPid>1&&Number.isSafeInteger(native.nativeOwnerPid)&&native.nativeOwnerPid>1);
  need(assertPublicationAncestor(native.writerPid).birth===native.writerBirth&&assertPublicationAncestor(native.nativeOwnerPid).birth===native.nativeOwnerBirth);
  need(process.platform==='win32'?native.group===null:native.group===native.writerPid&&native.nativeOwnerPid===native.writerPid);
  const result=await client(owner)(action);need(result.state==='active'&&result.authorized===true&&result.expiresAt>Date.now());
  unchanged(authorityFile,original);unchanged(nativeFile,nativeOriginal);assertOwnerAncestor(owner.owner);input.assertCurrent();return{authorized:true};
 }finally{input.close();}
}
function authorizePackagePublication(authorityFile,inputFile,action='package-publication-authorize'){
 const flag=Object.keys(writeActions).find(key=>writeActions[key]===action);need(flag,'package-publication-arguments-denied');
 // Windows includes native custody and ancestry rechecks in this same budget.
 const nativeTimeout=process.platform==='win32'?300000:120000;
 const deadline=performance.now()+Math.max(180000,nativeTimeout);let contention;
 for(;;){
 const remaining=deadline-performance.now();if(contention&&remaining<=0)throw contention;
 try{
  const timeout=action==='package-publication-latest-acquire'?Math.max(1,Math.floor(Math.min(nativeTimeout,remaining))):nativeTimeout;
  const raw=execFileSync(process.execPath,[__filename,flag,authorityFile,'--input',inputFile],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout,maxBuffer:4096,windowsHide:true});
  const value=JSON.parse(raw);closed(value,['authorized']);need(value.authorized===true);return value;
 }catch(error){
  if(error.code==='ETIMEDOUT')throw Error('native-publication-authorization-timeout');
  // Only explicit contention of the short latest gate is retried. Ownership,
  // credentials, unknown transport outcomes and source failures remain closed.
  if(action!=='package-publication-latest-acquire'||error.status!==1||error.signal||String(error.stderr).trim()!=='package-publication-coordinator-http-423'||performance.now()>=deadline)throw error;
  contention=error;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Math.min(1000,deadline-performance.now()));
 }}
}
async function incompleteDraft(authorityFile,releaseId,settle){
 need(process.platform==='darwin'&&process.getuid()>0&&Number.isSafeInteger(releaseId)&&releaseId>0,'package-publication-incomplete-draft-denied');
 const originals=[];
 const read=file=>{const original=held(file);originals.push({file,original});return JSON.parse(original.bytes);};
 const owner=parseOwner(read(authorityFile)),input=require('./github-package-release.cjs').parsePublicationInput(read(owner.input));
 const contract=require('./github-package-contract.cjs');
 const receipt=contract.parseReceipt(input.receipt),workspace=path.dirname(authorityFile);
 const sourceAdmission=Object.hasOwn(input,'sourceAdmission')?require('./package-source-policy.cjs').publication(input.sourceRoot,input.package,input.platform,input.source,receipt,input.sourceAdmission):null;
 need(!Object.hasOwn(input,'sourceAdmission')||sourceAdmission,'package-publication-incomplete-draft-source');
 need(owner.inputSha256===originals[1].original.sha256&&same(binding(input),owner.binding)&&files.hash(json(receipt))===input.receiptSha256,'package-publication-incomplete-draft-input');
 need(['desktop-app','host-app'].includes(input.package)&&input.platform==='mac'&&input.channel==='canary','package-publication-incomplete-draft-scope');
 const captures=path.join(os.homedir(),'.aglit-ai','package-cd','state','build-attempts',input.package==='host-app'?'host-mac':'desktop-mac');
 const targetId=path.basename(captures);
 let assertProducer=()=>{};
 const savedAttempt=path.dirname(path.dirname(input.sourceRoot))===captures&&path.basename(input.sourceRoot)==='source'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(path.basename(path.dirname(input.sourceRoot)));
 if(!savedAttempt){
  const admission=sourceAdmission?.admission,stateDirectory=path.join(os.homedir(),'.aglit-ai/package-cd/state');
  need(admission&&admission.targetId===targetId&&admission.stateFile===path.join(stateDirectory,targetId+'.json')&&admission.sourceRoot===input.sourceRoot&&admission.source===input.source,'package-publication-incomplete-draft-producer');
  const config=read(path.join(path.dirname(stateDirectory),'config.json'));
  const targets=Array.isArray(config.targets)?config.targets.filter(row=>row.id===admission.targetId):[];
  need(config.stateDirectory===stateDirectory&&targets.length===1&&targets[0].directory===input.sourceRoot&&targets[0].package==='packages/'+input.package&&targets[0].platform==='darwin','package-publication-incomplete-draft-producer');
  const git=args=>execFileSync('git',['--no-optional-locks','-C',input.sourceRoot,...args],{encoding:'utf8',timeout:15000,maxBuffer:65536,stdio:['ignore','pipe','ignore'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}}).trim();
  assertProducer=()=>need(git(['rev-parse','HEAD'])===input.source&&git(['status','--porcelain','--untracked-files=normal'])==='','package-publication-incomplete-draft-producer');assertProducer();
 }
 need(workspace===require('./pipeline-storage-paths.cjs').publicationWorkspace(input.package,input.platform,input.operationId)&&authorityFile===path.join(workspace,'publication-authority.json')&&owner.input===path.join(workspace,'publication-input.json'));
 need(input.stageEvidence===path.join(os.homedir(),'.aglit-ai','pipelines','release-artifacts','.package-publication-staging',input.operationId,'operation.json'));
 const terminalStage=read(input.stageEvidence);let stage=terminalStage,closedAt;
 if(originals.at(-1).original.sha256!==input.stageEvidenceSha256){
  need(terminalStage.state==='cleaned'&&Array.isArray(terminalStage.nativeChildren)&&terminalStage.nativeChildren.length>1&&terminalStage.nativeChildren.length<=32,'package-publication-incomplete-draft-stage');
  const completion=read(path.join(path.dirname(input.stageEvidence),'completion.json'));
  need(originals.at(-1).original.sha256===terminalStage.completionSha256&&completion.kind==='aglit-package-publication-stage-complete-v1'&&completion.id===input.operationId&&completion.terminalFailure===true&&completion.nativeStageReferenceClosureVerified===true&&completion.ownedNativeCommandGroupsClosed===true,'package-publication-incomplete-draft-stage-closure');
  closedAt=Date.parse(completion.completedAt);need(Number.isFinite(closedAt)&&closedAt>=owner.createdAt&&closedAt<=Date.now(),'package-publication-incomplete-draft-stage-closure');
  // Recover only the exact historical bytes pinned by the original input.
  // Cleanup appended the publication owner's exit and its own completion hashes.
  const pending={...terminalStage,state:'publication-pending'};delete pending.deleteIntentSha256;delete pending.completionSha256;
  pending.nativeChildren=terminalStage.nativeChildren.slice(0,-1);
  need(files.hash(json(pending))===input.stageEvidenceSha256,'package-publication-incomplete-draft-stage');stage=pending;
  const exited=terminalStage.nativeChildren.at(-1);
  need(exited.pid===owner.owner.pid&&Number.isSafeInteger(exited.status)&&exited.status>0&&exited.status<=255&&exited.signal===null&&exited.error===false&&exited.isolatedProcessGroup===true&&exited.groupAbsent===true,'package-publication-incomplete-draft-stage-closure');
 }
 need(stage.kind==='aglit-package-publication-stage-v1'&&stage.state==='publication-pending'&&stage.id===input.operationId&&stage.sourceRoot===input.sourceRoot&&stage.sourceRevision===input.source&&stage.requestedSource===input.source&&stage.workspace===workspace&&stage.packageName===input.package&&stage.platform===input.platform&&stage.releaseVersion===input.version&&stage.owner?.uid===process.getuid(),'package-publication-incomplete-draft-stage');
 need(Array.isArray(stage.nativeChildren)&&stage.nativeChildren.length>0&&stage.nativeChildren.length<=32&&stage.nativeChildren.every(row=>Number.isSafeInteger(row.pid)&&row.pid>1&&row.status===0&&row.signal===null&&row.error===false&&row.isolatedProcessGroup===true&&row.groupAbsent===true),'package-publication-incomplete-draft-stage-closure');
 const verification=read(path.join(workspace,'publication-verification-result.json'));closed(verification,['kind','binding','receiptSha256']);need(verification.kind==='aglit-native-package-publication-verification-v1'&&same(verification.binding,owner.binding)&&verification.receiptSha256===input.receiptSha256,'package-publication-incomplete-draft-verification');
 const children=['publication-child.json','publication-verification-child.json'].map(name=>{
  const child=read(path.join(workspace,name));closed(child,schema.$defs.child.required);
  need(child.kind===schema.$defs.child.properties.kind.const&&child.ownerPid===owner.owner.pid&&child.platform==='darwin'&&Number.isSafeInteger(child.writerPid)&&child.writerPid>1&&child.nativeOwnerPid===child.writerPid&&child.nativeOwnerBirth===child.writerBirth&&typeof child.writerBirth==='string'&&child.writerBirth.length>0&&child.group===child.writerPid);return child;
 });
 const resultPath=path.join(workspace,'publication-writer-result.json');
 function assertClosed(){
  sourceAdmission?.assertUnchanged();assertProducer();
  for(const row of originals)unchanged(row.file,row.original);
  need(files.read(resultPath)===null,'package-publication-result-already-recorded');
  const pids=[owner.owner.pid,stage.owner?.pid,...terminalStage.nativeChildren.flatMap(child=>[child.pid,-child.pid]),...children.flatMap(child=>[child.writerPid,-child.group])];
  for(const pid of pids){need(Number.isSafeInteger(pid)&&Math.abs(pid)>1);try{process.kill(pid,0);throw Error('package-publication-native-owner-live');}catch(error){need(error.code==='ESRCH','package-publication-native-closure-held');}}
 }
 const repo='Aglit-AI/'+input.package+'-release-canary';
 function github(suffix,absent=false){
  try{return JSON.parse(execFileSync('/opt/homebrew/bin/gh',['api','repos/'+repo+suffix],{encoding:'utf8',env:{...process.env,GH_PROMPT_DISABLED:'1'},timeout:20000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));}
  catch(error){
   if(absent&&error.status===1&&/\(HTTP 404\)/.test(String(error.stderr))){try{if(JSON.parse(String(error.stdout)).status==='404')return null;}catch{}}
   throw Error('package-publication-incomplete-draft-read-unavailable');
  }
 }
 function snapshot(){
  const repository=github('');need(Number.isSafeInteger(repository.id)&&repository.id>0&&repository.full_name===repo&&repository.private===false&&repository.archived===false&&repository.permissions?.push===true,'package-publication-incomplete-draft-repository');
  const release=github('/releases/'+releaseId),created=Date.parse(release.created_at),names=contract.releaseAssetNames(input.version,input.platform,input.package);
  need(release.id===releaseId&&release.tag_name==='v'+owner.binding.version&&release.draft===true&&release.prerelease===false&&release.published_at===null&&Number.isFinite(created)&&created>=owner.createdAt&&created<=owner.createdAt+300000&&Array.isArray(release.assets)&&release.assets.length<names.length,'package-publication-incomplete-draft-changed');
  // GitHub omits unfinished uploads from release.assets. Inspect the separate
  // list, including a possible starter placeholder for the first native asset.
  const assets=github('/releases/'+releaseId+'/assets?per_page=10');
  need(Array.isArray(assets)&&github('/git/ref/tags/v'+owner.binding.version,true)===null,'package-publication-incomplete-draft-not-private');
  let snapshots;
  if(release.assets.length){
   need(Number.isFinite(closedAt)&&assets.length>=release.assets.length&&assets.length<=release.assets.length+1&&assets.length<names.length&&new Set(assets.map(asset=>asset.id)).size===assets.length&&Date.parse(release.updated_at)>=created&&Date.parse(release.updated_at)<=closedAt,'package-publication-incomplete-draft-changed');
   const key=asset=>JSON.stringify([asset.id,asset.name,asset.size,asset.state,asset.digest,asset.created_at,asset.updated_at]);
   const uploaded=assets.filter(asset=>asset.state==='uploaded'),starter=assets.filter(asset=>asset.state==='starter');
   need(uploaded.length+starter.length===assets.length&&starter.length<=1&&same(release.assets.map(key).sort(),uploaded.map(key).sort()),'package-publication-incomplete-draft-asset-changed');
   uploaded.sort((a,b)=>names.indexOf(a.name)-names.indexOf(b.name));
   snapshots=uploaded.map((asset,index)=>{
    const expected=stage.assets.find(row=>row.name===names[index]),at=Date.parse(asset.created_at),updated=Date.parse(asset.updated_at);
    need(expected&&asset.name===names[index]&&Number.isSafeInteger(asset.id)&&asset.id>0&&asset.size===expected.size&&asset.state==='uploaded'&&asset.digest==='sha256:'+expected.sha256&&Number.isFinite(at)&&at>=created&&updated>=at&&updated<=closedAt,'package-publication-incomplete-draft-asset-changed');
    return{id:asset.id,name:asset.name,size:asset.size,state:asset.state,digest:asset.digest,createdAt:asset.created_at,updatedAt:asset.updated_at};
   });
   if(starter.length){
    const asset=starter[0],expected=stage.assets.find(row=>row.name===names[snapshots.length]),at=Date.parse(asset.created_at);
    need(expected&&asset.name===expected.name&&Number.isSafeInteger(asset.id)&&asset.id>0&&asset.size===expected.size&&asset.digest===null&&asset.updated_at===asset.created_at&&Number.isFinite(at)&&at>=Date.parse(snapshots.at(-1).updatedAt)&&at<=closedAt,'package-publication-incomplete-draft-asset-changed');
    snapshots.push({id:asset.id,name:asset.name,size:asset.size,state:'starter',digest:null,createdAt:asset.created_at,updatedAt:asset.updated_at});
   }
  }else{
   need(release.updated_at===release.created_at&&assets.length<=1,'package-publication-incomplete-draft-changed');
   snapshots=assets.map(asset=>{
   const expected=receipt.assets[0],at=Date.parse(asset.created_at);
   need(Number.isSafeInteger(asset.id)&&asset.id>0&&asset.name===expected.name&&asset.size===expected.size&&asset.state==='starter'&&asset.digest===null&&asset.updated_at===asset.created_at&&Number.isFinite(at)&&at>=created&&at<=owner.createdAt+300000,'package-publication-incomplete-draft-asset-changed');
   return{id:asset.id,name:asset.name,size:asset.size,state:asset.state,digest:null,createdAt:asset.created_at,updatedAt:asset.updated_at};
   });
  }
  return{kind:'aglit-abandoned-incomplete-draft-v1',repositoryId:repository.id,releaseId,tag:release.tag_name,createdAt:release.created_at,updatedAt:release.updated_at,assets:snapshots,tagAbsent:true};
 }
 const api=client(owner);assertClosed();
 const recoverable=value=>value.authorized===true&&(value.state==='held'||value.state==='active'&&value.expiresAt<=Date.now());
 const selected=await api('package-publication-inspect');need(recoverable(selected),'package-publication-original-held-draft-required');
 const first=snapshot();assertClosed();const second=snapshot();need(same(first,second),'package-publication-incomplete-draft-changed');assertClosed();
 const evidence={releaseId,snapshotSha256:files.hash(json(first))};
 if(!settle)return{version:1,state:selected.state,binding:owner.binding,nativeOwnerClosed:true,incompleteDraft:evidence};
 const latest=await api('package-publication-inspect');need(recoverable(latest),'package-publication-original-held-draft-required');assertClosed();
 const settled=await api('package-publication-settle',{outcome:'abandoned-incomplete-draft',nativeOwnerClosed:true,publicSnapshotSha256:null,incompleteDraft:evidence});
 need(settled.state==='closed','package-publication-incomplete-draft-settlement-held');assertClosed();
 return{version:1,state:settled.state,binding:owner.binding,nativeOwnerClosed:true,incompleteDraft:evidence};
}
function recoveryFailure(error,phase){
 const reason=error?.message;
 if(/^package-publication-recovery-(source-admission|parent-custody|native-proof|github|central-inspect(?:-(?:http-[1-5][0-9]{2}|transport|response|active|unauthorized))?|settlement)$/.test(reason))return Error(reason);
 if(phase==='central-inspect'){
  const status=/^package-publication-coordinator-http-([1-5][0-9]{2})$/.exec(reason);
  if(status)return Error('package-publication-recovery-central-inspect-http-'+status[1]);
  if(reason==='package-publication-coordinator-unavailable')return Error('package-publication-recovery-central-inspect-transport');
  if(reason==='package-publication-coordinator-content-type')return Error('package-publication-recovery-central-inspect-response');
 }
 return Error('package-publication-recovery-'+phase);
}
function requireRecoverableWindowsDraft(value){
 need(value.authorized===true,'package-publication-recovery-central-inspect-unauthorized');
 need(['held','closed'].includes(value.state),'package-publication-recovery-central-inspect-active');
}
async function preflightWindowsDraft(authorityFile,expected){
 // Read-only equivalent of --inspect, before any copied stage or archive scan.
 // This is an early rejection check, never native closure or write admission.
 try{
  need(process.platform==='win32'&&process.arch==='x64','package-publication-unpublished-native-required');
  closed(expected,['packageName','platform','channel','source','version']);
  need(expected.packageName==='desktop-app'&&expected.platform==='win'&&expected.channel==='canary','package-publication-resume-binding');
  const original=held(authorityFile),owner=parseOwner(JSON.parse(original.bytes));
  need(Object.entries(expected).every(([key,value])=>owner.binding[key]===value),'package-publication-resume-binding');
  const selected=await client(owner)('package-publication-inspect');unchanged(authorityFile,original);requireRecoverableWindowsDraft(selected);
  return{kind:'aglit-windows-publication-resume-preflight-v1',state:selected.state,authorized:selected.authorized};
 }catch(error){throw recoveryFailure(error,'central-inspect');}
}
async function unpublished(authorityFile,settle,releaseId){
 let phase='source-admission';try{
 need(process.platform==='win32'&&process.arch==='x64','package-publication-unpublished-native-required');
 canonical(authorityFile);
 const custodySchema=require('./package-publication-windows-recovery-custody.schema.json'),sourceHashes={},custody=require('./customer-controller-windows-custody.cjs');
 for(const name of custodySchema.properties.sourceHashes.required)sourceHashes[name]=files.hash(custody.heldBytes(path.join(__dirname,name),2097152));
 const request={authority:authorityFile,settle,node:process.execPath,toolingRoot:ROOT,sourceHashes,...(releaseId===undefined?{}:{releaseId})};need(require('./github-package-contract.cjs').fields(request,custodySchema));
 // The native parent holds the complete source, credential and evidence set
 // through the child's natural exit. No timeout signals a custody owner.
 phase='parent-custody';
 const text=await new Promise((resolve,reject)=>{
  const child=spawn('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-File',path.join(__dirname,'package-publication-windows-recovery-custody.ps1')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:process.env});
  const chunks=[];let bytes=0,errors=0,failed=false;const diagnostics=[];
  child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes<=32768)chunks.push(chunk);});child.stderr.on('data',chunk=>{errors+=chunk.length;if(errors<=4096)diagnostics.push(chunk);});
  child.once('error',()=>{failed=true;});child.stdin.on('error',()=>{failed=true;});child.stdin.end(json(request));
  child.once('close',(code,signal)=>{if(failed||code!==0||signal||bytes>32768||errors)reject(recoveryFailure(Error(Buffer.concat(diagnostics).toString('utf8').trim()),'parent-custody'));else resolve(Buffer.concat(chunks).toString('utf8'));});
 });
 const value=JSON.parse(text);closed(value,releaseId===undefined?['version','state','binding','nativeOwnerClosed','unpublished']:['version','state','binding','nativeOwnerClosed','incompleteDraft','draft']);need(value.version===1&&value.nativeOwnerClosed===true&&(settle?value.state==='closed':['held','closed'].includes(value.state))&&value.binding.platform==='win'&&value.binding.packageName==='desktop-app'&&value.binding.channel==='canary');
 if(releaseId!==undefined){
  const d=value.draft,rule=require('./package-native-publication.schema.json').$defs.resumeProof.properties.draft;need(require('./github-package-contract.cjs').fields(d,rule));
  value.draft={kind:d.kind,repositoryId:d.repositoryId,releaseId:d.releaseId,tag:d.tag,createdAt:d.createdAt,updatedAt:d.updatedAt,assets:d.assets.map(a=>({id:a.id,name:a.name,size:a.size,state:a.state,digest:a.digest,createdAt:a.createdAt,updatedAt:a.updatedAt})),tagAbsent:d.tagAbsent};
  need(value.incompleteDraft.releaseId===releaseId&&files.hash(json(value.draft))===value.incompleteDraft.snapshotSha256,'package-publication-resume-snapshot');
 }
 return value;
 }catch(error){throw recoveryFailure(error,phase);}
}
async function unpublishedHeld(authorityFile,settle,gate,releaseId){
 let phase='parent-custody';try{
 need(process.platform==='win32'&&process.arch==='x64','package-publication-unpublished-native-required');
 require('./package-publication-windows-recovery.cjs').assertCustodyParent(gate,authorityFile,ROOT);
 phase='source-admission';
 const originals=[];
 const read=(file,configuration=false)=>{const original=held(file,configuration);originals.push({file,original,configuration});return JSON.parse(original.bytes);};
 const owner=parseOwner(read(authorityFile)),input=require('./github-package-release.cjs').parsePublicationInput(read(owner.input));
 const contract=require('./github-package-contract.cjs'),receipt=contract.parseReceipt(input.receipt),workspace=path.dirname(authorityFile);
 need(input.package==='desktop-app'&&input.platform==='win'&&input.channel==='canary'&&(releaseId===undefined||input.sourceRoot===ROOT),'package-publication-unpublished-scope');
 need(owner.inputSha256===originals[1].original.sha256&&same(binding(input),owner.binding)&&files.hash(json(receipt))===input.receiptSha256,'package-publication-unpublished-input');
 need(authorityFile===path.join(workspace,'publication-authority.json')&&workspace===require('./pipeline-storage-paths.cjs').publicationWorkspace(input.package,input.platform,input.operationId)&&owner.input===path.join(workspace,'publication-input.json'));
 need(input.stageEvidence===path.join(os.homedir(),'.aglit-ai','pipelines','release-artifacts','.package-publication-staging',input.operationId,'operation.json'));
 const stage=read(input.stageEvidence),completionPath=path.join(path.dirname(input.stageEvidence),'completion.json'),completion=read(completionPath),completionSha256=originals.at(-1).original.sha256;
 const verification=read(path.join(workspace,'publication-verification-result.json'));closed(verification,['kind','binding','receiptSha256']);need(verification.kind==='aglit-native-package-publication-verification-v1'&&same(verification.binding,owner.binding)&&verification.receiptSha256===input.receiptSha256,'package-publication-unpublished-verification');
 const children=['publication-child.json','publication-verification-child.json'].map(name=>{const child=read(path.join(workspace,name));closed(child,schema.$defs.child.required);return child;});
 const config=read(owner.configPath,true);
 phase='native-proof';
 const native=require('./package-publication-windows-recovery.cjs').prepare({owner,input,terminalStage:stage,children,completionSha256,githubExecutable:config.githubExecutable,retainedTooling:releaseId!==undefined,read:file=>{need(file===completionPath);return completion;}});
 phase='source-admission';
 // Abandonment preserves the frozen source reference but cannot publish a build
 // or qualify a successor; its current Pipeline run may legitimately advance.
 if(Object.hasOwn(input,'sourceAdmission')){
  need(input.sourceAdmission.file===path.join(input.sourceRoot,'.deploy-state','desktop-app-source-admission.json'),'package-publication-unpublished-source');
  read(input.sourceAdmission.file);need(originals.at(-1).original.sha256===input.sourceAdmission.sha256,'package-publication-unpublished-source');
 }
 function assertClosed(){
  phase='source-admission';for(const row of originals)unchanged(row.file,row.original,row.configuration);
  need(files.read(path.join(workspace,'publication-writer-result.json'))===null,'package-publication-result-already-recorded');phase='native-proof';native.assertClosed();
 }
 const repo='Aglit-AI/desktop-app-release-canary',tag='v'+input.version;
 function github(args,absent=false){
  try{return JSON.parse(execFileSync(native.gh,['api',...args,'--hostname','github.com'],{encoding:'utf8',env:{...process.env,GH_PROMPT_DISABLED:'1'},timeout:20000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));}
  catch(error){if(absent&&error.status===1&&/\(HTTP 404\)/.test(String(error.stderr))){try{if(JSON.parse(String(error.stdout)).status==='404')return null;}catch{}}throw Error('package-publication-unpublished-read-unavailable');}
 }
 function snapshot(){assertClosed();phase='github';
  const repository=github(['repos/'+repo]);need(Number.isSafeInteger(repository.id)&&repository.id>0&&repository.full_name===repo&&repository.private===false&&repository.archived===false&&repository.permissions?.push===true,'package-publication-unpublished-repository');
  const query='query($owner:String!,$name:String!,$tag:String!){repository(owner:$owner,name:$name){release(tagName:$tag){databaseId isDraft}}}';
  const graph=github(['graphql','-f','query='+query,'-f','owner=Aglit-AI','-f','name=desktop-app-release-canary','-f','tag='+tag]);
  need(!graph.errors&&graph.data?.repository&&Object.hasOwn(graph.data.repository,'release')&&graph.data.repository.release===null,'package-publication-unpublished-release-exists');
  need(github(['repos/'+repo+'/releases/tags/'+tag],true)===null&&github(['repos/'+repo+'/git/ref/tags/'+tag],true)===null,'package-publication-unpublished-release-exists');
  return{kind:'aglit-abandoned-unpublished-v1',repositoryId:repository.id,repository:repo,tag,releaseAbsent:true,tagAbsent:true};
 }
 if(releaseId!==undefined){
  need(Number.isSafeInteger(releaseId)&&releaseId>0,'package-publication-incomplete-draft-denied');
  // Reuse the Mac route's private, ordered prefix proof. A starter/unknown
  // upload is deliberately not recoverable through this continuation.
  const closedAt=Date.parse(completion.completedAt),names=contract.releaseAssetNames(input.version,'win',input.package);
  const retained=input.resume?readWindowsDraftResume(input,authorityFile):null;
  if(retained){read(input.resume.authority.file);read(path.join(workspace,'publication-resume-proof.json'));need(retained.releaseId===releaseId&&retained.assets.length===names.length,'package-publication-resume-proof');}
  const createdFloor=retained?Date.parse(retained.createdAt):Math.max(owner.createdAt,Date.parse(children[0].writerBirth));
  function draftSnapshot(){assertClosed();phase='github';
   const repository=github(['repos/'+repo]);need(repository.full_name===repo&&repository.private===false&&repository.archived===false&&repository.permissions?.push===true&&Number.isSafeInteger(repository.id),'package-publication-incomplete-draft-repository');
   const release=github(['repos/'+repo+'/releases/'+releaseId]),assets=github(['repos/'+repo+'/releases/'+releaseId+'/assets?per_page=10']),created=Date.parse(release.created_at);
   need(release.id===releaseId&&release.tag_name===tag&&release.draft===true&&release.prerelease===false&&release.published_at===null&&Number.isFinite(created)&&created>=createdFloor&&created<=closedAt&&Date.parse(release.updated_at)>=created&&Date.parse(release.updated_at)<=closedAt&&Array.isArray(release.assets)&&Array.isArray(assets)&&assets.length>0&&assets.length<=names.length&&assets.length===release.assets.length&&github(['repos/'+repo+'/git/ref/tags/'+tag],true)===null,'package-publication-incomplete-draft-changed');
   const key=a=>JSON.stringify([a.id,a.name,a.size,a.state,a.digest,a.created_at,a.updated_at]);
   need(new Set(assets.map(a=>a.id)).size===assets.length&&same(assets.map(key).sort(),release.assets.map(key).sort()),'package-publication-incomplete-draft-changed');
   assets.sort((a,b)=>names.indexOf(a.name)-names.indexOf(b.name));
   const rows=assets.map((asset,index)=>{const expected=stage.assets.find(a=>a.name===names[index]),at=Date.parse(asset.created_at),updated=Date.parse(asset.updated_at);
    need(expected&&asset.name===names[index]&&Number.isSafeInteger(asset.id)&&asset.id>0&&asset.size===expected.size&&asset.state==='uploaded'&&asset.digest==='sha256:'+expected.sha256&&Number.isFinite(at)&&at>=created&&updated>=at&&updated<=closedAt,'package-publication-incomplete-draft-asset-changed');
    return{id:asset.id,name:asset.name,size:asset.size,state:asset.state,digest:asset.digest,createdAt:asset.created_at,updatedAt:asset.updated_at};});
   const snapshot={kind:'aglit-abandoned-incomplete-draft-v1',repositoryId:repository.id,releaseId,tag,createdAt:release.created_at,updatedAt:release.updated_at,assets:rows,tagAbsent:true};
   if(retained)need(same(snapshot,retained),'package-publication-incomplete-draft-changed');return snapshot;
  }
  phase='central-inspect';const api=client(owner),selected=await api('package-publication-inspect');requireRecoverableWindowsDraft(selected);
  const first=draftSnapshot();assertClosed();const second=draftSnapshot();need(same(first,second),'package-publication-incomplete-draft-changed');assertClosed();
  const evidence={releaseId,snapshotSha256:files.hash(json(first))};
  if(!settle)return{version:1,state:selected.state,binding:owner.binding,nativeOwnerClosed:true,incompleteDraft:evidence,draft:first};
  phase='central-inspect';const latest=await api('package-publication-inspect');requireRecoverableWindowsDraft(latest);assertClosed();
  phase='settlement';const result=await api('package-publication-settle',{outcome:'abandoned-incomplete-draft',nativeOwnerClosed:true,publicSnapshotSha256:null,incompleteDraft:evidence});
  need(result.state==='closed','package-publication-incomplete-draft-settlement-held');assertClosed();
  return{version:1,state:result.state,binding:owner.binding,nativeOwnerClosed:true,incompleteDraft:evidence,draft:first};
 }
 phase='source-admission';const api=client(owner);assertClosed();phase='central-inspect';const selected=await api('package-publication-inspect');need(selected.state==='held'&&selected.authorized===true,'package-publication-original-held-unpublished-required');
 const first=snapshot();assertClosed();const second=snapshot();need(same(first,second),'package-publication-unpublished-changed');assertClosed();
 const evidence={snapshotSha256:files.hash(json(first))};
 if(!settle)return{version:1,state:selected.state,binding:owner.binding,nativeOwnerClosed:true,unpublished:evidence};
 phase='central-inspect';const latest=await api('package-publication-inspect');need(latest.state==='held'&&latest.authorized===true,'package-publication-original-held-unpublished-required');assertClosed();
 phase='settlement';const result=await api('package-publication-settle',{outcome:'abandoned-unpublished',nativeOwnerClosed:true,publicSnapshotSha256:null,unpublished:evidence});
 need(result.state==='closed','package-publication-unpublished-settlement-held');assertClosed();return{version:1,state:result.state,binding:owner.binding,nativeOwnerClosed:true,unpublished:evidence};
 }catch(error){throw recoveryFailure(error,phase);}
}
async function resumeWindowsDraft(input){
 need(process.platform==='win32'&&input.platform==='win'&&input.package==='desktop-app'&&input.channel==='canary'&&input.resume,'package-publication-resume-denied');
 const ref=input.resume.authority,original=held(ref.file);need(original.sha256===ref.sha256,'package-publication-resume-authority-changed');
 const previous=parseOwner(JSON.parse(original.bytes));need(previous.binding.packageName===input.package&&previous.binding.channel===input.channel&&previous.binding.platform===input.platform&&previous.binding.source===input.source&&previous.binding.version===input.version&&previous.binding.receiptSha256===input.receiptSha256,'package-publication-resume-binding');
 const proof=await unpublished(ref.file,true,input.resume.releaseId);unchanged(ref.file,original);
 need(proof.state==='closed'&&proof.nativeOwnerClosed===true&&proof.binding.operationId!==input.operationId&&proof.binding.packageName===input.package&&proof.binding.channel===input.channel&&proof.binding.platform===input.platform&&proof.binding.source===input.source&&proof.binding.version===input.version&&proof.binding.receiptSha256===input.receiptSha256&&proof.incompleteDraft.releaseId===input.resume.releaseId&&proof.incompleteDraft.snapshotSha256===input.resume.snapshotSha256,'package-publication-resume-binding');
 return proof.draft;
}
function readWindowsDraftResume(input,authorityFile){
 need(process.platform==='win32'&&input.resume,'package-publication-resume-denied');
 const original=held(input.resume.authority.file);need(original.sha256===input.resume.authority.sha256,'package-publication-resume-authority-changed');
 const authority=parseOwner(JSON.parse(held(authorityFile).bytes)),proof=JSON.parse(held(path.join(path.dirname(authorityFile),'publication-resume-proof.json')).bytes),rule=require('./package-native-publication.schema.json').$defs.resumeProof,contract=require('./github-package-contract.cjs');
 closed(proof,rule.required);need(proof.kind===rule.properties.kind.const&&same(proof.binding,binding(input))&&same(proof.owner,authority.owner)&&proof.authoritySha256===input.resume.authority.sha256&&proof.snapshotSha256===input.resume.snapshotSha256&&contract.fields(proof.draft,rule.properties.draft)&&files.hash(json(proof.draft))===input.resume.snapshotSha256&&proof.draft.releaseId===input.resume.releaseId,'package-publication-resume-proof');
 return proof.draft;
}
async function own(inputFile){
 const input=await admission(inputFile);let timer,activeHeartbeat,stopping=false,centralHeld=false,api,owner;const authorityFile=path.join(path.dirname(inputFile),'publication-authority.json');
 const interrupted=()=>{stopping=true;centralHeld=true;if(api)void api('package-publication-settle',{outcome:'uncertain',nativeOwnerClosed:false,publicSnapshotSha256:null}).catch(()=>{});};
 process.on('SIGINT',interrupted);process.on('SIGTERM',interrupted);process.on('SIGHUP',interrupted);
 try{
  input.assertCurrent();
  // Independent native verification precedes the distributed write reservation.
  const verification=await nativeChild('verify',inputFile);
  need(verification.success&&verification.nativeClosed,verification.failure??'package-publication-verification-held');
  const verified=held(path.join(path.dirname(inputFile),'publication-verification-result.json')),proof=JSON.parse(verified.bytes);
  closed(proof,['kind','binding','receiptSha256']);need(proof.kind==='aglit-native-package-publication-verification-v1'&&same(proof.binding,binding(input.input))&&proof.receiptSha256===input.input.receiptSha256);input.assertCurrent();need(!stopping,'package-publication-owner-interrupted');
  const resumeDraft=input.input.resume?await resumeWindowsDraft(input.input):null;input.assertCurrent();
  const identity=processIdentity(process.pid),configPath=canonical(process.env.AGLIT_PIPELINE_RUNNER_CONFIG||path.join(os.homedir(),'.aglit-ai/pipeline/config.json'));
  owner=parseOwner({kind:schema.properties.kind.const,input:inputFile,inputSha256:input.original.sha256,configPath,binding:binding(input.input),ownerNonce:crypto.randomBytes(32).toString('hex'),owner:{pid:process.pid,birth:identity.birth},createdAt:Date.now()});
  const resumeFile=path.join(path.dirname(inputFile),'publication-resume-proof.json');let resumeProof;
  if(resumeDraft){
   files.exclusive(resumeFile,json({kind:'aglit-native-package-publication-resume-v1',binding:owner.binding,owner:owner.owner,authoritySha256:input.input.resume.authority.sha256,snapshotSha256:input.input.resume.snapshotSha256,draft:resumeDraft}));resumeProof=held(resumeFile);
  }
  files.exclusive(authorityFile,json(owner));const authority=held(authorityFile);api=client(owner);
  const claimed=await api('package-publication-claim');need(claimed.state==='active'&&claimed.expiresAt>Date.now()&&!stopping,'package-publication-claim-unavailable');
  const beat=()=>{timer=setTimeout(()=>{activeHeartbeat=(async()=>{try{unchanged(authorityFile,authority);const result=await api('package-publication-heartbeat');if(result.state!=='active'||result.expiresAt<=Date.now())centralHeld=true;}catch{centralHeld=true;}finally{beat();}})();},20000);};beat();
  input.assertCurrent();unchanged(authorityFile,authority);need(!stopping&&!centralHeld);
  unchanged(path.join(path.dirname(inputFile),'publication-verification-result.json'),verified);if(resumeProof)unchanged(resumeFile,resumeProof);
  const result=await nativeChild('write',inputFile,authorityFile);clearTimeout(timer);await activeHeartbeat;clearTimeout(timer);
  input.assertCurrent();unchanged(authorityFile,authority);if(resumeProof)unchanged(resumeFile,resumeProof);
  const receiptFile=path.join(path.dirname(inputFile),'publication-writer-result.json');let snapshot;
  if(result.success&&result.nativeClosed){const record=held(receiptFile),value=JSON.parse(record.bytes);closed(value,['kind','binding','publicSnapshotSha256']);need(value.kind==='aglit-native-package-publication-result-v1'&&same(value.binding,owner.binding)&&HEX.test(value.publicSnapshotSha256));snapshot=value.publicSnapshotSha256;}
  let settled;
  if(snapshot)settled=await api('package-publication-settle',{outcome:'verified',nativeOwnerClosed:true,publicSnapshotSha256:snapshot});
  else if(result.nativeClosed){try{settled=await api('package-publication-settle',{outcome:'no-write',nativeOwnerClosed:true,publicSnapshotSha256:null});}catch{settled=await api('package-publication-settle',{outcome:'uncertain',nativeOwnerClosed:true,publicSnapshotSha256:null});}}
  else settled=await api('package-publication-settle',{outcome:'uncertain',nativeOwnerClosed:false,publicSnapshotSha256:null});
  need(snapshot&&settled.state==='closed',result.failure??'package-publication-outcome-held');
  const repository='Aglit-AI/'+owner.binding.packageName+'-release'+(owner.binding.channel==='canary'?'-canary':'');
  return{published:true,url:'https://github.com/'+repository+'/releases/tag/v'+owner.binding.version,package:owner.binding.packageName,platform:owner.binding.platform,version:owner.binding.version,sourceCommit:owner.binding.source,repository,publicSnapshotSha256:snapshot};
 }catch(error){if(api)try{await api('package-publication-settle',{outcome:'uncertain',nativeOwnerClosed:false,publicSnapshotSha256:null});}catch{/* No expired or uncertain owner is reassigned. */}throw error;}
 finally{clearTimeout(timer);await activeHeartbeat?.catch(()=>{});clearTimeout(timer);process.removeListener('SIGINT',interrupted);process.removeListener('SIGTERM',interrupted);process.removeListener('SIGHUP',interrupted);input.close();}
}
async function main(){const a=process.argv.slice(2);
 if(a.length===1&&a[0]==='--preflight-mac'){
  need(process.platform==='darwin','package-publication-mac-native-required');
  const file=canonical(process.env.AGLIT_PIPELINE_RUNNER_CONFIG||path.join(os.homedir(),'.aglit-ai/pipeline/config.json')),saved=held(file,true),config=JSON.parse(saved.bytes);
  if(Object.hasOwn(config,'commandCredentialPath')||Object.hasOwn(config,'ingressCredentialPath')){
   need(typeof config.commandCredentialPath==='string'&&typeof config.ingressCredentialPath==='string');
   const token=held(config.commandCredentialPath).bytes.toString('utf8').trim(),gate=held(config.ingressCredentialPath).bytes.toString('utf8').trim();
   need(token.length>0&&token.length<=8192&&gate.length>0&&gate.length<=8192&&!/[\r\n]/.test(token+gate));
  }else await macReady();
  unchanged(file,saved,true);return{kind:'aglit-mac-publication-credential-ready-v1',ready:true};
 }
 if(a.length===4&&['--inspect-incomplete-draft-held','--settle-incomplete-draft-held'].includes(a[0])&&a[2]==='--release-id'&&/^[1-9][0-9]{0,15}$/.test(a[3])){const raw=fs.readFileSync(0,'utf8');need(raw.length>0&&raw.length<=8192);return unpublishedHeld(a[1],a[0]==='--settle-incomplete-draft-held',JSON.parse(raw),Number(a[3]));}
 if(a.length===2&&['--inspect-unpublished-held','--settle-unpublished-held'].includes(a[0])){const raw=fs.readFileSync(0,'utf8');need(raw.length>0&&raw.length<=8192);return unpublishedHeld(a[1],a[0]==='--settle-unpublished-held',JSON.parse(raw));}
 if(a.length===2&&['--inspect-unpublished','--settle-unpublished'].includes(a[0]))return unpublished(a[1],a[0]==='--settle-unpublished');
 if(a.length===4&&['--inspect-incomplete-draft','--settle-incomplete-draft'].includes(a[0])&&a[2]==='--release-id'&&/^[1-9][0-9]{0,15}$/.test(a[3]))return process.platform==='win32'?unpublished(a[1],a[0]==='--settle-incomplete-draft',Number(a[3])):incompleteDraft(a[1],Number(a[3]),a[0]==='--settle-incomplete-draft');
 if(a.length===2&&a[0]==='--inspect'){
  need(['darwin','win32'].includes(process.platform));const original=held(a[1]),owner=parseOwner(JSON.parse(original.bytes));
  const result=await client(owner)('package-publication-inspect');unchanged(a[1],original);return result;
 }
 if(a.length===2&&a[0]==='--input')return own(a[1]);
 if(a.length===4&&Object.hasOwn(writeActions,a[0])&&a[2]==='--input')return authorize(a[1],a[3],writeActions[a[0]]);
 if(a.length===3&&a[0]==='--writer-gate'||a.length===2&&a[0]==='--verify-gate'){
  need(['darwin','win32'].includes(process.platform)&&fs.readFileSync(0,'utf8')==='run\n');const args=a[0]==='--verify-gate'?['--native-verify',a[1]]:['--native-write',a[1],a[2]];const result=spawnSync(process.execPath,[path.join(__dirname,'github-package-release.cjs'),...args],{cwd:ROOT,env:process.env,stdio:'inherit',windowsHide:true});need(!result.error&&result.status===0&&!result.signal);return;
 }throw Error('package-publication-arguments-denied');
}
module.exports={incompleteDraft,preflightWindowsDraft,resumeWindowsDraft,readWindowsDraftResume,prepareWindowsDraft:unpublished,nativePublicationFailure,authorizePackagePublication,assertPublicationAncestor,assertPublicationStageRole};
if(require.main===module)main().then(value=>{if(value)process.stdout.write(JSON.stringify(value)+'\n');}).catch(error=>{console.error(/^[a-z0-9-]{1,80}$/.test(error.message)?error.message:'package-publication-owner-held');process.exitCode=1;});
