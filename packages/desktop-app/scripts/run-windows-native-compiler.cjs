'use strict';
// Build-only finite compiler lifetime; never selects or publishes an artifact.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {windowsNativeBuildRequire}=require('./windows-native-build-require.cjs');
const sourceNames=Object.freeze([
 'packages/desktop-app/scripts/run-windows-native-compiler.cjs',
 'packages/desktop-app/scripts/run-windows-native-compiler.ps1',
 'packages/desktop-app/schema/windows-native-compiler.schema.json',
 'scripts/deploy/windows-build-native-job.ps1',
 'scripts/deploy/package-publication-windows-retirement.ps1',
 'packages/desktop-app/scripts/windows-native-build-require.cjs',
]);
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const need=value=>{if(!value)throw Error('Original finite Windows compiler invocation required');};
function runWindowsNativeCompiler(options,toolPackage='desktop-app'){
 need(options&&Object.keys(options).sort().join(',')==='args,compiler,cwd,environment,output,root,sourceCommit');
 const {root,sourceCommit,compiler,args,cwd,environment,output}=options;
 need(process.platform==='win32'&&process.arch==='x64'&&root===path.resolve(__dirname,'../../..')&&
  (sourceCommit===undefined||/^[a-f0-9]{40}$/.test(sourceCommit))&&path.isAbsolute(compiler)&&path.basename(compiler).toLowerCase()==='cl.exe'&&
  path.isAbsolute(cwd)&&path.isAbsolute(output)&&Array.isArray(args)&&args.every(arg=>typeof arg==='string'&&!/["\0\r\n]/.test(arg)&&!arg.endsWith('\\')));
 const sources=sourceNames.map(name=>{const file=path.join(root,name),bytes=fs.readFileSync(file);if(sourceCommit)need(bytes.equals(execFileSync('git',['-C',root,'show',sourceCommit+':'+name],{windowsHide:true,maxBuffer:1048576})));return{name,file,bytes,sha256:hash(bytes)};});
 const unchanged=()=>{for(const row of sources)need(hash(fs.readFileSync(row.file))===row.sha256);};
 const bytes=name=>sources.find(row=>row.name===name).bytes;
 const typeSource=name=>{const text=bytes(name).toString('utf8'),start=text.indexOf('using System;'),end=text.indexOf("\n'@",start);need(start>=0&&end>start);return Buffer.from(text.slice(start,end)).toString('base64');};
 const schema=JSON.parse(bytes(sourceNames[2]));
 const Ajv=windowsNativeBuildRequire(root,toolPackage)('ajv/dist/2020').default,ajv=new Ajv({strict:true});
 const requestValidator=ajv.compile({...schema,$ref:'#/$defs/request'}),resultValidator=ajv.compile({...schema,$ref:'#/$defs/result'});
 const custody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
 const before=custody.admitWindowsArtifactFiles([compiler])[0];
 const capsule=path.join(output,'compiler-job');
 const operationId=crypto.randomUUID(),originSha256=hash(Buffer.from(JSON.stringify({sources:sources.map(({name,sha256})=>({name,sha256})),compilerSha256:before.sha256,sourceCommit:sourceCommit??null})));
 // Windows environment names are case-insensitive; preserve the caller's last override.
 const compilerEnvironment=Object.fromEntries(Object.entries(environment).map(([name,value])=>[name.toUpperCase(),value]));
 const request={version:1,compiler,args,cwd,environment:compilerEnvironment,ownerPid:process.pid,node:process.execPath,capsule,
  typeSource:typeSource(sourceNames[4]),jobSource:typeSource(sourceNames[3]),operationId,originSha256};
 need(requestValidator(request)&&Buffer.byteLength(JSON.stringify(request))<=1048576);
 custody.createPrivateWindowsDirectory(capsule);unchanged();
 const bootstrap=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json;if(($v.PSObject.Properties.Name|Sort-Object)-join','-cne'code,request'){throw 'Closed compiler envelope required'};[Console]::SetIn([IO.StringReader]::new($v.request));. ([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($v.code))))`;
 const system=process.env.SystemRoot||'C:\\Windows',env={SystemRoot:system,WINDIR:system,PATH:path.join(system,'System32'),PSModulePath:path.join(system,'System32/WindowsPowerShell/v1.0/Modules')};
 for(const name of ['TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
 let response;
 try{response=execFileSync(path.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(bootstrap,'utf16le').toString('base64')],
  {input:JSON.stringify({code:bytes(sourceNames[1]).toString('base64'),request:JSON.stringify(request)}),cwd:root,env,encoding:'utf8',windowsHide:true,timeout:240000,maxBuffer:1048576});}
 finally{unchanged();}
 const result=JSON.parse(response);need(resultValidator(result)&&result.operationId===operationId&&result.originSha256===originSha256);
 const after=custody.admitWindowsArtifactFiles([compiler])[0];need(before.identity===after.identity&&before.sha256===after.sha256);
 custody.writePrivateWindowsFile(path.join(capsule,'compiler-result.json'),Buffer.from(JSON.stringify(result)+'\n'));
 if(result.exitCode!==0||result.completionReason!=='natural'||!result.helpersTerminationRequested)throw Error('Native compiler failed; original invocation and output retained');
 return result;
}
module.exports={runWindowsNativeCompiler,sourceNames};
