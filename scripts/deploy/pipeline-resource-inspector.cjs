'use strict';
// An independent read-only listener: never interrupts the installer build lease.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {PipelineRunnerConnection}=require('./pipeline-runner-connection.cjs');
const config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG,'utf8'));
if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('A native Mac resource inspector is required');
const token=fs.readFileSync(config.buildCredentialPath,'utf8').trim(),ingress=fs.readFileSync(config.ingressCredentialPath,'utf8').trim();
const endpoint=require('./pipeline-runner-endpoint.cjs').pipelineRunnerEndpoint(config);
const connection=new PipelineRunnerConnection({endpoint,token,ingress,dependencyRoot:process.env.AGLIT_PIPELINE_RESOURCE_DEPENDENCY_ROOT||path.resolve(__dirname,'../..'),channel:'builds'});
const lock=path.join(config.stateDirectory,'resource-inspector.lock');
const fd=fs.openSync(lock,'wx',0o600);fs.writeSync(fd,String(process.pid));
let stopping=false,child,lastError='';
const api=body=>connection.request(body);
function stop(){stopping=true;connection.close();child?.kill('SIGTERM');}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,stop);
function inspect(job){
 return new Promise((resolve,reject)=>{
  const env={...process.env};delete env.PIPELINE_BUILD_TOKEN;delete env.PIPELINE_RUNNER_TOKEN;
  child=spawn(process.execPath,[path.join(__dirname,'pipeline-resource-recovery.cjs')],{env,stdio:['pipe','pipe','pipe']});
  let output='',size=0;
  child.stdout.on('data',chunk=>{size+=chunk.length;if(size>16000)child.kill('SIGTERM');else output+=chunk;});
  // SDK/key paths and child errors never enter pipeline logs.
  child.stderr.resume();child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(job));
  const timer=setTimeout(()=>child?.kill('SIGTERM'),120000);
  child.on('error',()=>{clearTimeout(timer);child=null;reject(Error('Read-only inspector could not start'));});
  child.on('exit',code=>{clearTimeout(timer);child=null;if(code!==0||size>16000)return reject(Error('Read-only inspection failed; original release remains protected'));try{resolve(JSON.parse(output));}catch{reject(Error('Invalid inspection response'));}});
 });
}
(async()=>{
 try{
  while(!stopping){
   try{
    await connection.waitForWake();if(stopping)break;
    let claimed;
    do{
     const {job}=await api({action:'claim-resource-inspection',platform:'mac'});claimed=Boolean(job);if(!job)break;
     if(job.action!=='reconcile'||job.reconciliationTargetAction!=='resource-release'||!['testflight','google-play','public-worker','website','web-app'].includes(job.resourceId))throw Error('Unexpected resource inspection assignment');
     let lost=false;
     const heartbeat=setInterval(()=>{void api({action:'heartbeat',jobId:job.id,lease:job.lease}).catch(()=>{lost=true;child?.kill('SIGTERM');});},15000);
     try{
      const reconciliation=await inspect(job);
      // Preserve the bounded, credential-free observation before transmission.
      // A successful inspection job can still report an unknown release outcome.
      if(!/^[a-f0-9-]{36}$/.test(job.id))throw Error('Invalid inspection identity');
      const receipts=path.join(config.stateDirectory,'resource-inspection-receipts');
      fs.mkdirSync(receipts,{recursive:true,mode:0o700});
      const directory=fs.lstatSync(receipts);
      if(!directory.isDirectory()||directory.isSymbolicLink()||(directory.mode&0o077)||directory.uid!==process.getuid())throw Error('Unsafe inspection receipt directory');
      fs.writeFileSync(path.join(receipts,job.id+'.json'),JSON.stringify(reconciliation)+'\n',{flag:'wx',mode:0o600});
      if(!lost)await api({action:'complete',jobId:job.id,lease:job.lease,success:true,results:[],reconciliation});
      console.log(JSON.stringify({inspectionJob:job.id,completed:!lost}));
     }catch(error){
      console.error('Resource reconciliation rejected: '+String(error.message||'inspection unavailable').slice(0,200));
      if(!lost)await api({action:'complete',jobId:job.id,lease:job.lease,success:false,error:'Read-only resource inspection could not verify the outcome; original release remains protected'}).catch(()=>{});
     }finally{clearInterval(heartbeat);}
     lastError='';
    }while(claimed&&!stopping);
   }catch(error){
    if(stopping)break;
    const message=String(error.message||'Resource inspection unavailable').slice(0,200);
    if(message!==lastError){console.error(message);lastError=message;}
    await new Promise(resolve=>setTimeout(resolve,15000));
   }
  }
 }finally{connection.close();fs.closeSync(fd);fs.unlinkSync(lock);}
})().catch(()=>{console.error('Resource inspector stopped; prior release ownership preserved');process.exitCode=1;});
