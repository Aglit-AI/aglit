#!/usr/bin/env node
'use strict';
// Queue coordination stays on the controller; Windows commands run on the
// configured native builder over its existing authenticated SSH connection.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const actions={build:'build',canary:'deploy:canary','verify-canary':'deploy:verify-canary',production:'deploy','verify-production':'deploy:verify-production'};
const need=(v,m)=>{if(!v)throw Error(m);};
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
function atomic(file,value){const temp=file+'.'+crypto.randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600});fs.renameSync(temp,file);}
function run(exe,args,{input,...options}={}){return new Promise((resolve,reject)=>{
 const child=spawn(exe,args,{stdio:['pipe','pipe','pipe'],windowsHide:true,...options});let out='',err='';
 child.stdout.on('data',b=>{out+=b;if(out.length>8*1024*1024)child.kill();});
 child.stderr.on('data',b=>{err=(err+b).slice(-4096);});
 child.on('error',reject);child.on('exit',code=>code===0?resolve(out.trim()):reject(Error(exe+' failed: '+err)));
 child.stdin.on('error',()=>{});child.stdin.end(input);
});}
async function worker(file){
 const plan=JSON.parse(fs.readFileSync(file)),base=path.dirname(file),root=plan.sourceRoot;
 need(process.platform==='win32'&&/^[a-f0-9]{40}$/.test(plan.source)&&actions[plan.action]&&path.isAbsolute(root),'Invalid Windows queue job');
 // Every action shares one mutable compiler workspace. A retained unknown
 // owner prevents replacement; per-job receipts and build outputs are retained.
 try{fs.mkdirSync(path.join(base,'admitted'));}catch(error){if(error.code==='EEXIST')return;throw error;}
 const lock=path.join(plan.cache,'native-command.lock');
 const state=value=>atomic(path.join(base,'state.json'),{source:plan.source,action:plan.action,...value});
 let admitted=false,locked=false;
 try{
  state({status:'preparing',closureConfirmed:false,pid:process.pid});
  for(;;){try{fs.mkdirSync(lock);locked=true;break;}catch(error){if(error.code!=='EEXIST')throw error;await new Promise(resolve=>setTimeout(resolve,5000));}}
  const source=require(path.join(plan.bootstrap,'pipeline-build-source.cjs'));
  if(plan.action==='build')await source.prepareBuildSource({repository:plan.repository,directory:root,sourceCommit:plan.source,sourcePaths:plan.sourcePaths,
   owner:plan.sourceOwner,mkdir:d=>fs.promises.mkdir(d,{recursive:true}),run:(exe,args,options)=>run(exe,args,options),assertReusable:async()=>{}});
  need(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()===plan.source,'Windows source differs');
  const fleet=require(path.join(root,'scripts/deploy/customer-guest-public-fleet.cjs')).derivePublicFleetExclusions(fs.readFileSync(path.join(root,'packages/pipeline-app/data/managed-device-registry.json')));
  // Build and publication must use one immutable input identity, not a new
  // job-relative path for each queue action.
  const privateFiles=require(path.join(root,'scripts/deploy/pipeline-windows-private.cjs'));
  const inputs=path.join(plan.cache,'inputs',sha(fleet));
  await privateFiles.ensurePrivateDirectory(inputs);
  const retain=(file,bytes)=>{
   bytes=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);
   if(fs.existsSync(file))need(privateFiles.heldPrivateBytes(file,1048576).equals(bytes),'Retained Windows input or canary policy differs');
   else privateFiles.writePrivateBytes(file,bytes);
  };
  const fleetFile=path.join(inputs,'fleet.json'),nativeFile=path.join(inputs,'native-input.json');
  retain(fleetFile,fleet);
  const nativeBytes=Buffer.from(JSON.stringify({kind:'aglit-package-cd-windows-native-input-v1',package:'desktop-app',windowsSigningPolicy:'unsigned-build-only',
   inputs:{AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS:{path:fleetFile,sha256:sha(fleet)}}}));
  retain(nativeFile,nativeBytes);
  if(plan.allowUnsignedCanary===true){
   const state=path.join(root,'.deploy-state');
   await privateFiles.ensurePrivateDirectory(state);
   retain(path.join(state,'windows-publication-policy.json'),JSON.stringify({kind:'aglit-windows-continuous-publication-policy-v1',package:'desktop-app',platform:'win',
    sourceRoot:root,nativeBuildInputSha256:sha(nativeBytes),channels:['canary'],windowsSigningPolicy:'unsigned-user-accepted'}));
  }
  const environment={AGLIT_PACKAGE_CD_SOURCE_COMMIT:plan.source,AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT:nativeFile,AGLIT_PACKAGE_CD_STATE_DIRECTORY:path.join(plan.cache,'state')};
  fs.mkdirSync(environment.AGLIT_PACKAGE_CD_STATE_DIRECTORY,{recursive:true});
  const launch=path.join(base,'launch.json');
  atomic(launch,{token:crypto.randomUUID(),script:actions[plan.action],cwd:path.join(root,'packages/desktop-app'),
   cacheDirectory:plan.cache,buildDirectory:root,nativeEnvironment:environment,stateDirectory:environment.AGLIT_PACKAGE_CD_STATE_DIRECTORY,
   runId:plan.runId,sourceCommit:plan.source,configRevision:plan.configRevision,logPath:path.join(base,'log.json'),receiptPath:path.join(base,'receipt.json')});
  admitted=true;
  await require(path.join(root,'packages/pipeline-app/src/device-pipeline-command.cjs')).supervise(launch);
 }catch(error){state({status:admitted?'interrupted':'failed',closureConfirmed:!admitted,error:String(error.message).slice(0,1000),completedAt:new Date().toISOString()});process.exitCode=1;}
 finally{
  const name=fs.existsSync(path.join(base,'receipt.json'))?'receipt.json':'state.json',receipt=JSON.parse(fs.readFileSync(path.join(base,name)));
  if(locked&&receipt.closureConfirmed===true)fs.rmdirSync(lock);
 }
}
async function command(action){
 need(process.platform==='darwin'&&actions[action],'Use the configured Mac queue coordinator and a supported Windows action');
 const root=path.resolve(__dirname,'../..'),files=require('../deploy/package-receipt-files.cjs');
 const selected=files.read(path.join(os.homedir(),'.aglit-ai/pipelines/windows-runner.json'));need(selected,'Windows runner has not been configured');
 const config=JSON.parse(selected.bytes);
 need(config.version===1&&/^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+$/.test(config.sshTarget)&&/^[A-F0-9-]{36}$/.test(config.hardwareUuid)&&
  typeof config.sourceOwner==='string'&&config.sourceOwner.length<=256&&(config.allowUnsignedCanary===undefined||typeof config.allowUnsignedCanary==='boolean')&&[config.node,config.cache,config.repository].every(v=>typeof v==='string'&&/^[A-Za-z]:[\\/][A-Za-z0-9_.\\/ -]+$/.test(v)),'Invalid private Windows runner');
 const source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 need(/^[a-f0-9]{40}$/.test(source)&&(!process.env.AGLIT_PIPELINE_SOURCE_COMMIT||source===process.env.AGLIT_PIPELINE_SOURCE_COMMIT),'Queue source differs');
 need(fs.readFileSync(__filename).equals(execFileSync('git',['show',source+':scripts/windows/pipeline-command.cjs'],{cwd:root})), 'Windows runner must match committed source');
 const runId=process.env.AGLIT_PIPELINE_RUN_ID;need(/^[a-f0-9-]{36}$/.test(runId||''),'Windows execution requires its pipeline run');
 const ssh=['-o','BatchMode=yes','-o','ConnectTimeout=8','-o','StrictHostKeyChecking=yes',config.sshTarget,'powershell.exe','-NoProfile','-NonInteractive','-Command','-'];
 const remote=code=>run('ssh',ssh,{input:"$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop'\n& '"+config.node+"' -e \"eval(Buffer.from('"+Buffer.from(code).toString('base64')+"','base64').toString())\"\nif($LASTEXITCODE){exit $LASTEXITCODE}\n"});
 const identity=await remote("console.log(require('child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-CimInstance Win32_ComputerSystemProduct).UUID'],{encoding:'utf8'}).trim())");
 need(identity===config.hardwareUuid,'Windows runner hardware differs');
 const attempt=path.basename(path.dirname(process.env.AGLIT_PIPELINE_RESULT_FILE||''));
 need(/^[a-f0-9-]{36}$/.test(attempt),'Windows execution requires its pipeline attempt');
 const win=path.win32,job=win.join(config.cache,'jobs',runId+'-'+action+'-'+attempt),request=win.join(job,'request.json');
 const sourceRoot=win.join(config.cache,'builds','win32-x64-node137','reusable-v1','source'),bootstrap=win.join(config.cache,'bootstrap',source);
 await remote("const files=require("+JSON.stringify(win.join(sourceRoot,'scripts/deploy/pipeline-windows-private.cjs'))+");(async()=>{for(const p of "+JSON.stringify([job,bootstrap])+")await files.ensurePrivateDirectory(p);})().catch(e=>{console.error(e.message);process.exitCode=1;});");
 const previous=await remote("console.log(require('child_process').execFileSync('git',['-C',"+JSON.stringify(config.repository)+",'rev-parse','refs/heads/master'],{encoding:'utf8'}).trim())");
 need(/^[a-f0-9]{40}$/.test(previous),'Windows source repository unavailable');
 if(previous!==source){
  const bundle=path.join(os.tmpdir(),'aglit-windows-'+crypto.randomUUID()+'.bundle');
  try{
   execFileSync('git',['bundle','create',bundle,'HEAD','^'+previous],{cwd:root,stdio:'pipe'});
   const target=win.join(job,'source.bundle');
   await run('scp',['-q','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','StrictHostKeyChecking=yes',bundle,config.sshTarget+':'+target.replaceAll('\\','/')]);
   await remote("require('child_process').execFileSync('git',['-C',"+JSON.stringify(config.repository)+",'fetch',"+JSON.stringify(target)+",'+HEAD:refs/heads/master'],{stdio:'pipe'});");
  }finally{if(fs.existsSync(bundle))fs.unlinkSync(bundle);}
 }
 for(const [local,name] of [[__filename,'entry.cjs'],[path.join(root,'packages/pipeline-app/src/pipeline-build-source.cjs'),'pipeline-build-source.cjs'],[path.join(root,'packages/pipeline-app/src/pipeline-build-source.schema.json'),'pipeline-build-source.schema.json']]){
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-windows-bootstrap-')),file=path.join(temporary,name);
  try{fs.writeFileSync(file,execFileSync('git',['show',source+':'+path.relative(root,local).split(path.sep).join('/')],{cwd:root}));
   await run('scp',['-q','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','StrictHostKeyChecking=yes',file,config.sshTarget+':'+win.join(bootstrap,name).replaceAll('\\','/')]);
  }finally{if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(temporary);}
 }
 const sourcePaths=execFileSync('git',['ls-tree','-d','--name-only',source],{cwd:root,encoding:'utf8'}).trim().split('\n').filter(p=>!p.startsWith('.'));
 const plan={source,action,runId,configRevision:process.env.AGLIT_PIPELINE_CONFIG_REVISION||sha(source),repository:config.repository,cache:config.cache,sourceOwner:config.sourceOwner,sourceRoot,sourcePaths,bootstrap,allowUnsignedCanary:config.allowUnsignedCanary===true};
 const task='Aglit Pipeline '+attempt+' '+action;
 const ps=[
  "$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop'",
  "$plan=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+Buffer.from(JSON.stringify(plan)).toString('base64')+"'))",
  "$file='"+request+"'",
  "if(Test-Path -LiteralPath $file){if((Get-Content -LiteralPath $file -Raw) -cne $plan){throw 'Existing Windows job binding differs'}}else{",
  "[IO.File]::WriteAllText($file,$plan,(New-Object Text.UTF8Encoding($false)))",
  "$a=New-ScheduledTaskAction -Execute '"+config.node+"' -Argument '\""+win.join(bootstrap,'entry.cjs')+"\" --worker \""+request+"\"' -WorkingDirectory '"+config.cache+"'",
  "$p=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited",
  "$s=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 4) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew",
  "Register-ScheduledTask -TaskName '"+task+"' -InputObject (New-ScheduledTask -Action $a -Principal $p -Settings $s)|Out-Null",
  "Start-ScheduledTask -TaskName '"+task+"'",
  "}",
  "Write-Output 'admitted'"
 ].join(';')+'\n';
 console.log('Windows '+action+' requested at '+source+'; observing retained native job');
 await run('ssh',ssh,{input:ps}).catch(()=>console.error('Windows admission response unavailable; observing the original job without replay')); 
 let sequence=0;
 for(;;){
  let packet;try{packet=JSON.parse(await remote("const fs=require('fs'),p=require('path'),b="+JSON.stringify(job)+";const read=f=>{try{return JSON.parse(fs.readFileSync(p.join(b,f)))}catch(e){if(e.code==='ENOENT')return null;throw e;}};const r=read('receipt.json')||read('state.json');console.log(JSON.stringify({requestSha:read('request.json')&&require('crypto').createHash('sha256').update(fs.readFileSync(p.join(b,'request.json'))).digest('hex'),receipt:r&&{status:r.status,closureConfirmed:r.closureConfirmed,exitCode:r.exitCode,result:r.result,error:r.error},log:read('log.json')}));"));}catch{console.error('Windows observation unavailable; original native job retained');await new Promise(resolve=>setTimeout(resolve,5000));continue;}
  for(const chunk of packet.log?.chunks||[])if(chunk.sequence>sequence){process.stdout.write(chunk.text);sequence=chunk.sequence;}
  if(packet.requestSha)need(packet.requestSha===sha(JSON.stringify(plan)),'Windows job request binding changed');
  const receipt=packet.receipt;
  if(receipt?.closureConfirmed===true){
   if(receipt.status==='waiting'){fs.writeFileSync(process.env.AGLIT_PIPELINE_RESULT_FILE,JSON.stringify({version:1,pending:true,message:receipt.error||'Windows native capacity is waiting'}),{mode:0o600});return;}
   if(receipt.status!=='succeeded')throw Error(receipt.error||'Windows package command failed');
   if(receipt.result&&process.env.AGLIT_PIPELINE_RESULT_FILE)fs.writeFileSync(process.env.AGLIT_PIPELINE_RESULT_FILE,JSON.stringify({version:1,message:receipt.result.message}),{mode:0o600});
   console.log('Windows '+action+' succeeded at '+source);return;
  }
  if(receipt?.status==='interrupted')throw Error(receipt.error||'Windows command outcome is uncertain; original job retained');
  await new Promise(resolve=>setTimeout(resolve,5000));
 }
}
if(require.main===module)(process.argv[2]==='--worker'?worker(process.argv[3]):command(process.argv[2])).catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={command,worker};

