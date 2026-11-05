'use strict';
// Original live projection owner only; the caller retains its opaque creation token.
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const {need,hash}=files;
const loadedSelf=hash(fs.readFileSync(__filename));
function source(context){
 const names=['pipeline-host-projection-native.ps1','package-publication-windows-retirement.ps1','windows-build-native-job.ps1','pipeline-host-projection-native.cjs'];
 const root=path.join(context.capsule,'native-inputs');if(!fs.existsSync(root))files.exclusiveDirectory(root);files.directory(root,true);
 const rows=names.map(name=>{
  const sourcePath=path.join(__dirname,name),before=fs.lstatSync(sourcePath,{bigint:true});need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size>0n&&before.size<=131072n,'Bounded original native source required');
  const fd=fs.openSync(sourcePath,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let bytes;
  try{const stamp=s=>['dev','ino','size','nlink','mtimeNs','ctimeNs'].map(k=>String(s[k])).join(':');need(stamp(before)===stamp(fs.fstatSync(fd,{bigint:true})),'Original source changed opening');bytes=fs.readFileSync(fd);need(stamp(before)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(before)===stamp(fs.lstatSync(sourcePath,{bigint:true})),'Original source changed reading');}finally{fs.closeSync(fd);}
  const sha256=hash(bytes);if(name==='pipeline-host-projection-native.cjs')need(sha256===loadedSelf,'Loaded native adapter differs from source');
  const file=path.join(root,name),previous=files.read(file);if(previous)need(previous.sha256===sha256,'Original private tooling selection changed');else files.exclusive(file,bytes);
  return {path:file,sourcePath,bytes,sha256};
 });
 const selection=JSON.stringify({kind:'aglit-host-projection-native-inputs-v1',projectionSha256:context.original.sha256,files:rows.map(({path,sourcePath,sha256})=>({path,sourcePath,sha256}))})+'\n';
 const manifest=path.join(root,'selection.json'),previous=files.read(manifest);if(previous)need(previous.bytes.equals(Buffer.from(selection)),'Original native input selection changed');else files.exclusive(manifest,selection);
 const type=bytes=>{const text=bytes.toString('utf8'),start=text.indexOf('using System;'),end=text.indexOf("\n'@",start);need(start>=0&&end>start,'Original native custody type required');return Buffer.from(text.slice(start,end)).toString('base64');};
 return {rows,types:[type(rows[1].bytes),type(rows[2].bytes)],script:rows[0].bytes.toString('base64')};
}
async function invoke(context,mode,options={}){
 need(process.platform==='win32'&&process.arch==='x64','Original Windows projection adapter required');
 const environment={...process.env,...options.env};for(const key of ['PIPELINE_RUNNER_TOKEN','PIPELINE_BUILD_TOKEN','PIPELINE_GITHUB_TOKEN'])delete environment[key];
 const inputs=source(context),request={mode,projection:context.value.projectionRoot,capsule:context.capsule,projectionSha256:context.original.sha256,owner:context.value.producer,types:inputs.types,sourceFiles:inputs.rows.map(({path,sourcePath,sha256})=>({path,sourcePath,sha256})),requesterPid:process.pid,
  command:mode==='run'?fs.realpathSync(options.command):null,args:mode==='run'?options.args:[],cwd:mode==='run'?options.cwd:null,environment:mode==='run'?environment:null,intentSha256:mode==='retire'?options.intentSha256:null};
 const input=JSON.stringify({code:inputs.script,request:JSON.stringify(request)});need(Buffer.byteLength(input)<=128000,'Original native request bound exceeded');
 const bootstrap=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json;if((@($v.PSObject.Properties.Name|Sort-Object)-join',')-cne'code,request'){exit 1};[Console]::SetIn([IO.StringReader]::new($v.request));. ([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($v.code))))`;
 const program=String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,args=['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(bootstrap,'utf16le').toString('base64')];
 let output;
 if(options.run)output=await options.run(program,args,{cwd:context.value.sourceRoot,input,capture:true,timeout:options.timeout??660000,env:{SystemRoot:String.raw`C:\Windows`,WINDIR:String.raw`C:\Windows`}});
 else output=await new Promise((resolve,reject)=>{
  const child=spawn(program,args,{cwd:context.value.sourceRoot,windowsHide:true,stdio:['pipe','pipe','pipe']});let stdout='',stderr='',over=false;
  const timer=setTimeout(()=>{over=true;child.kill();},120000);
  child.stdout.on('data',b=>{stdout+=b;if(Buffer.byteLength(stdout)>262144){over=true;child.kill();}});child.stderr.on('data',b=>{stderr+=b;if(Buffer.byteLength(stderr)>4096){over=true;child.kill();}});
  child.once('error',reject);child.once('close',(status,signal)=>{clearTimeout(timer);status===0&&!signal&&!over&&!stderr?resolve(stdout):reject(Error('Original native retirement custody unconfirmed'));});child.stdin.end(input);
 });
 for(const row of inputs.rows)need(hash(fs.readFileSync(row.sourcePath))===row.sha256&&files.read(row.path)?.sha256===row.sha256,'Original native helper changed');
 const result=JSON.parse(output);need(result.kind==='aglit-host-projection-native-result-v1'&&result.mode===mode&&result.projectionSha256===context.original.sha256,'Native projection result differs');
 need(Object.keys(result).sort().join(',')===(mode==='run'?'assignedBeforeResume,exitCode,forcedHelpers,jobEmptyVerified,kind,mode,payloadSealed,projectionSha256,reason,stderr,stdout':'assignedBeforeResume,disposition,freeBytesAfter,freeBytesBefore,jobEmptyVerified,kernelDispositionVerified,kind,mode,netFreeBytes,payloadBytes,projectionSha256'),'Closed native projection result required');
 if(mode==='retire')need(['payloadBytes','freeBytesBefore','freeBytesAfter','netFreeBytes'].every(key=>Number.isSafeInteger(result[key]))&&result.payloadBytes>=0&&result.freeBytesBefore>=0&&result.freeBytesAfter>=0&&result.netFreeBytes===result.freeBytesAfter-result.freeBytesBefore,'Measured native byte counters required');
 return result;
}
module.exports={invoke};
