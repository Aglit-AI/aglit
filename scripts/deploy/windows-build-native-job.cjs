'use strict';
// Invoked only through the original build's opaque reservation. Never adopts a
// legacy child and never deletes output or signals a process outside its job.
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const {need,hash}=files;
// .NET helper publishes otherwise leave an MSBuild node / Roslyn compiler server
// (dotnet.exe) and the VC telemetry tip (vctip.exe) alive after the build, so the
// job never drains and the build is refused as "descendants-held". Keep every
// build tool inside this job's lifetime. Case-insensitive, like Windows.
const BUILD_TOOL_LIFETIME={MSBUILDDISABLENODEREUSE:'1',DOTNET_CLI_USE_MSBUILD_SERVER:'0',UseSharedCompilation:'false',DOTNET_CLI_TELEMETRY_OPTOUT:'1',VSCMD_SKIP_SENDTELEMETRY:'1'};
function jobEnvironment(context){
  const env={...process.env};
  for(const key of Object.keys(env))if(Object.keys(BUILD_TOOL_LIFETIME).some(name=>name.toLowerCase()===key.toLowerCase())||key.toLowerCase()==='aglit_package_build_reservation')delete env[key];
  return {...env,...BUILD_TOOL_LIFETIME,AGLIT_PACKAGE_BUILD_RESERVATION:JSON.stringify(context.reservation)};
}
function run(context,policy){
  need(process.platform==='win32'&&process.arch==='x64'&&['signed','unsigned-user-accepted','unsigned-build-only'].includes(policy),'Original Windows build job required');
  const {capsule,origin,originFile,rows,originalOperation}=context;
  context.unchanged();
  const sourceRoot=path.resolve(__dirname,'../..');need(origin.sourceRoot===sourceRoot,'Original Windows producer source required');
  const source=p=>{const row=rows.find(v=>v.path===path.join(sourceRoot,'scripts/deploy',p));need(row,'Windows build job source changed');return row.bytes;};
  const parent=source('package-publication-windows-retirement.ps1').toString('utf8'),start=parent.indexOf('using System;'),end=parent.indexOf("\n'@",start);need(start>=0&&end>start,'Original Windows native source required');
  const program=source('windows-build-native-job.ps1');
  const request={kind:'aglit-original-windows-build-job-request-v1',capsule,originSha256:originFile.sha256,originalOperationSha256:originalOperation.sha256,operationId:origin.operationId,owner:origin.owner,expectedNode:origin.nodeImage,packageName:origin.packageName,sourceRoot,policy,node:process.execPath,requesterPid:process.pid,typeSource:Buffer.from(parent.slice(start,end)).toString('base64'),sourceFiles:rows.map(({path,sha256})=>({path,sha256})),environment:jobEnvironment(context)};
  need(Buffer.byteLength(JSON.stringify(request))<=1048576,'Windows build environment exceeds bounded native request');
  const bootstrap=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json;if(($v.PSObject.Properties.Name|Sort-Object)-join','-cne'code,request'){exit 1};$b=[Convert]::FromBase64String($v.code);if($b.Length-lt1-or$b.Length-gt65536){exit 1};[Console]::SetIn([IO.StringReader]::new($v.request));. ([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($b)))`;
  const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};
  for(const key of ['TEMP','TMP'])if(process.env[key])env[key]=process.env[key];
  const child=spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(bootstrap,'utf16le').toString('base64')],{cwd:sourceRoot,env,input:JSON.stringify({code:program.toString('base64'),request:JSON.stringify(request)}),encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe'],timeout:6*60*60*1000+60000,maxBuffer:262144});
  context.unchanged();
  // A native receipt may already exist even if its PowerShell parent failed.
  // Keep the same refusal and never print raw output, paths or environment data.
  if(child.error||child.signal||child.status!==0||child.stderr){
    const code=child.error?.code;
    const reason=child.error ? (['ETIMEDOUT','ENOBUFS','ENOENT','EACCES'].includes(code)?code:'spawn error')
      : child.signal ? 'interrupted'
      : child.stderr?.trim()==='windows-original-build-job-unavailable' ? 'native verification failed'
      : child.status!==0 ? 'PowerShell failed' : 'unexpected PowerShell diagnostics';
    const status=Number.isInteger(child.status)?child.status:'unknown';
    const response=child.stdout?.length?'response received':'no response';
    throw Error(`Original Windows build job closure unconfirmed; preserve original custody (${reason}, exit ${status}, ${response})`);
  }
  const result=JSON.parse(child.stdout);need(result&&Object.keys(result).sort().join(',')==='completionSha256,kind,nativePid,stderr,stdout'&&result.kind==='aglit-original-windows-build-job-result-v1'&&result.nativePid===child.pid,'Windows build job result differs');
  const completion=files.read(path.join(capsule,'windows-build-job-complete.json'));need(completion?.sha256===result.completionSha256,'Original Windows build job receipt unavailable');
  const record=JSON.parse(completion.bytes);
  need(record.kind==='aglit-original-windows-build-job-complete-v1'&&record.operationId===origin.operationId&&record.originSha256===originFile.sha256&&record.originalOperationSha256===originalOperation.sha256&&record.jobEmptyVerified===true&&record.assignedBeforeResume===true&&record.sourceRetirementAuthorized===false&&record.nativeDescendantClosureVerified===false&&['natural','command-failure','timeout','owner-exited','output-budget','descendants-held','native-error'].includes(record.completionReason),'Original Windows owned job completion differs');
  const stdout=Buffer.from(result.stdout,'base64'),stderr=Buffer.from(result.stderr,'base64');need(stdout.toString('base64')===result.stdout&&stderr.toString('base64')===result.stderr&&stdout.length+stderr.length<=65536&&hash(stdout)===record.stdoutSha256&&hash(stderr)===record.stderrSha256,'Original Windows build job logs changed');
  need(['natural','command-failure'].includes(record.completionReason)&&Number.isSafeInteger(record.exitCode)&&record.exitCode>=0&&record.exitCode<=4294967295&&(record.completionReason==='natural')===(record.exitCode===0),'Original Windows build interrupted; original job receipt and outputs preserved');
  return {status:record.exitCode,signal:null,error:null,stdout:stdout.toString('utf8'),stderr:stderr.toString('utf8')};
}
module.exports={run};
