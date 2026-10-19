#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os'),http=require('node:http'),{createRequire}=require('node:module');
const {privateDirectory,regular,atomic}=require('./pipeline-device-files.cjs');
const {openPipelineDeviceStorage}=require('./pipeline-device-storage.cjs');
const {createPipelineDeviceRuntime}=require('./pipeline-device-runtime.cjs');
const {createPipelineDeviceBridge}=require('./pipeline-device-bridge.cjs');
const {createPipelineTransferManager}=require('./pipeline-device-transfer-manager.cjs');
const {buildDeviceEngine}=require('./pipeline-device-build.cjs');
async function main(){
 const root=path.resolve(__dirname,'../..'),configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
 const config=JSON.parse(regular(configPath));
 const source=require('./pipeline-listener-update.cjs').verifyDeviceServiceProfile({root,config,configPath});
 const launched=require('node:child_process').execFileSync('/bin/launchctl',['print','gui/'+process.getuid()+'/ai.aglit.pipeline.service'],{encoding:'utf8',timeout:5000,maxBuffer:128000,stdio:['ignore','pipe','pipe']});
 if(Number(launched.match(/^\s*pid = (\d+)\s*$/m)?.[1])!==process.pid)throw Error('Original selected device service owner required');
 const selector=require('./pipeline-device-selector.cjs').createDeviceEngineSelector({root,config,configPath});
 const directory=privateDirectory(path.join(config.stateDirectory,'device-service'),true),control=openPipelineDeviceStorage({directory});
 let runtime,engine,closing=false,restoring,upgradePending;
 const unpin=require('./pipeline-tooling-retention.cjs').registerTooling(config,root),retainedEnginePins=[];let enginePin=()=>{};
 const dependency=createRequire(path.join(config.runnerDependencyRoot||config.repo,'package.json'));
 if(dependency('ws/package.json').version!=='8.21.0')throw Error('Reviewed service transport required');
 const WebSocket=dependency('ws'),headers={build:regular(config.buildCredentialPath,32768).toString().trim(),command:regular(config.commandCredentialPath,32768).toString().trim(),ingress:regular(config.ingressCredentialPath,32768).toString().trim()};
 // Reuse the original device's existing GitHub authorization in memory. It
 // preserves configured workflow dispatch without copying cloud secrets.
 const githubToken=require('node:child_process').execFileSync(config.githubExecutable||'gh',['auth','token'],{encoding:'utf8',timeout:10000,maxBuffer:32768,stdio:['ignore','pipe','pipe']}).trim();
 if(!githubToken)throw Error('Original GitHub authorization unavailable');
 const env={PIPELINE_BUILD_TOKEN:headers.build,PIPELINE_RUNNER_TOKEN:headers.command,PIPELINE_INGRESS_TOKEN:headers.ingress,PIPELINE_GITHUB_TOKEN:githubToken};
 const recoverySupport=require('./pipeline-device-recovery.cjs');
 const installed=recoverySupport.verifyTransportBaseline({config,configPath,root,source,installationBytes:regular(path.join(directory,'installation.json'))});
 const maintenance=installed.source===source?undefined:recoverySupport.transportPlan(config,source);
 const protocol=require(installed.bundle);
 const keyPath=path.join(os.homedir(),'Library/Application Support/Aglit AI/app-rsa-key.pem'),privateKey=crypto.createPrivateKey(regular(keyPath,32768));
 const publicBytes=crypto.createPublicKey(privateKey).export({type:'spki',format:'der'}),registered=crypto.createPublicKey(protocol.pipelineController.publicKey).export({type:'spki',format:'der'});
 if(!publicBytes.equals(registered))throw Error('Original registered device proof unavailable');
 let pointer=await control.storage.get('__device_active');
 const endpointFile=path.join(directory,'endpoint.json'),socketPath=path.join(directory,'service-'+process.pid+'-'+crypto.randomBytes(8).toString('hex')+'.sock');
 let lastEndpoint;
 const publishEndpoint=()=>{const value={version:1,deviceId:protocol.pipelineControllerId,source:engine?.source??source,pid:process.pid,socketPath,epoch:runtime?.active?pointer?.epoch??null:null};const encoded=JSON.stringify(value);if(encoded===lastEndpoint)return;atomic(endpointFile,value);lastEndpoint=encoded;};
 async function restore(authority){
  if(restoring)return restoring;
  restoring=(async()=>{
   if(closing)throw Error('Original device service is stopping');
   if(authority.location!=='device'||typeof authority.epoch!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(authority.epoch))throw Error('Verified original authority required');
   if(runtime?.active){if(pointer?.epoch!==authority.epoch||pointer.manifestHash!==authority.manifestHash||pointer.chain!==authority.chain)throw Error('Original authority changed');return pointer;}
   const staged=privateDirectory(path.join(directory,'transfers',authority.epoch));
   const opened=openPipelineDeviceStorage({directory:staged});let progress,engineRecord,recoveryRecord;
   try{progress=await opened.storage.get('__device_progress');engineRecord=await opened.storage.get('__device_engine');if(maintenance)recoveryRecord=await opened.storage.get('__device_engine_recovery:'+maintenance.operationId);}finally{opened.close();}
   if(!progress||!['staged','committed'].includes(progress.phase)||progress.transferId!==authority.epoch||progress.manifestHash!==authority.manifestHash||progress.chain!==authority.chain)throw Error('Original local state seal unavailable');
   let engineSource=engineRecord?.source??source,engineRoot=engineRecord?.root??root;
   let admission;
   if(maintenance){
    const p=maintenance.plan;
    if(progress.phase!=='committed')throw Error('Original committed import required');
    if(pointer?.epoch!==p.epoch||pointer.manifestHash!==p.manifestHash||pointer.chain!==p.chain)throw Error('Original retained authority differs');
    if(recoveryRecord){
     if(!recoverySupport.recoveryReceipt(recoveryRecord,maintenance))throw Error('Original maintenance receipt differs');
     recoverySupport.native('/usr/bin/git',['-C',root,'merge-base','--is-ancestor',p.source,engineSource]);
    }else{
     admission=recoverySupport.restoreAdmission({config,configPath,root,source,authority,progress,engine:engineRecord});
     engineSource=source;engineRoot=root;
    }
   }
   if(engineSource===source&&engineRoot!==root||engineSource!==source&&require('./pipeline-listener-update.cjs').verifyDeviceServiceProfile({root:engineRoot,config,configPath})!==engineSource)throw Error('Persisted engine source changed');
   const bundle=await buildDeviceEngine({root:engineRoot,config,source:engineSource,directory,existingOnly:true});
   if(admission?bundle.sha256!==maintenance.plan.nextEngineSha256:engineRecord&&bundle.sha256!==engineRecord.sha256)throw Error('Persisted engine source changed');
   const pin=engineRoot===root?()=>{}:require('./pipeline-tooling-retention.cjs').registerTooling(config,engineRoot);
   const loaded=require(bundle.file),next=createPipelineDeviceRuntime({directory:staged,PipelineState:loaded.PipelineState,env});
   try{
    if(admission)next.initializeRecovery({...admission,record:{source:engineSource,root:engineRoot,sha256:bundle.sha256}});
    else next.initialize();
    if(!maintenance){
     await next.storage.put('__device_progress',{...progress,phase:'committed'});
     await next.storage.put('__device_engine',{source:engineSource,root:engineRoot,sha256:bundle.sha256});
     pointer={epoch:authority.epoch,manifestHash:authority.manifestHash,chain:authority.chain};
     await control.storage.put('__device_active',pointer);
     const witness=path.join(directory,'authority.json');
     if(fs.existsSync(witness)){if(JSON.stringify(JSON.parse(regular(witness)))!==JSON.stringify(pointer))throw Error('Original committed authority changed');}
     else atomic(witness,pointer);
    }
    if(closing)throw Error('Original device service is stopping');
    // A committed recovery receipt skips the recovery constructor on retry.
    // Normal startup initializes the selected engine and finalizes these pins.
    selector.select(engineRoot);next.activate();runtime=next;
    engine={source:engineSource,root:engineRoot,sha256:bundle.sha256};enginePin=pin;
    publishEndpoint();return pointer;
   }
   catch(error){await next.close();pin();throw error;}
  })();try{return await restoring;}finally{restoring=undefined;}
 }
 const transfers=createPipelineTransferManager({root,directory});
 const bridge=createPipelineDeviceBridge({WebSocket,endpoint:'wss://pipeline.aglit.ai/api/pipeline/runner/connection?channel=controller',headers,source,privateKey,protocol,getRuntime:()=>runtime,getEpoch:()=>pointer?.epoch??null,restore,prepareTransfer:transfers.prepare,startTransfer:transfers.start});
 const equal=(a,b)=>{const x=crypto.createHash('sha256').update(String(a??'')).digest(),y=crypto.createHash('sha256').update(String(b??'')).digest();return crypto.timingSafeEqual(x,y);};
 function nativeRequest(req){return new Request('https://pipeline.internal'+req.url,{method:req.method,headers:Object.fromEntries(Object.entries(req.headers).filter(([,v])=>typeof v==='string'))});}
 async function authorized(req,buildOnly=false){const request=nativeRequest(req),scope=await protocol.pipelineRunnerScope(request,env);return scope&&(!buildOnly||scope==='build-runner')&&equal(req.headers['x-aglit-pipeline-ingress'],headers.ingress)?scope:null;}
 async function upgrade(sourceRoot){
  if(upgradePending)return upgradePending;
  upgradePending=(async()=>{
   if(closing||!runtime?.active||transfers.busy)throw Error('Original active device service required');
   if(typeof sourceRoot!=='string'||sourceRoot.length>4096)throw Error('Closed engine update required');
   const nextSource=require('./pipeline-listener-update.cjs').verifyDeviceServiceProfile({root:sourceRoot,config,configPath});
   if(nextSource===engine.source){selector.select(engine.root);publishEndpoint();return {source:nextSource,updated:false};}
   require('node:child_process').execFileSync('git',['--no-optional-locks','-C',config.repo,'merge-base','--is-ancestor',engine.source,nextSource],{timeout:10000,stdio:'pipe'});
   await runtime.admitUpgrade(nextSource);
   const pin=require('./pipeline-tooling-retention.cjs').registerTooling(config,sourceRoot);
   let committed=false,previousPin;
   try{const bundle=await buildDeviceEngine({root:sourceRoot,config,source:nextSource,directory,existingOnly:true}),loaded=require(bundle.file);
    selector.select(engine.root,sourceRoot);
    await runtime.upgrade({PipelineState:loaded.PipelineState,record:{root:sourceRoot,source:nextSource,sha256:bundle.sha256}});committed=true;engine={root:sourceRoot,source:nextSource,sha256:bundle.sha256};previousPin=enginePin;enginePin=pin;selector.select(sourceRoot);publishEndpoint();try{previousPin();previousPin=undefined;}catch{}if(previousPin)retainedEnginePins.push(previousPin);return {source:nextSource,updated:true};
   }catch(error){if(!committed){try{selector.select(engine.root);}catch{}pin();}else if(previousPin)retainedEnginePins.push(previousPin);throw error;}
  })();try{return await upgradePending;}finally{upgradePending=undefined;}
 }
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Type','application/json');
  try{
   if(closing||req.method!=='POST'||!['/api/pipeline/runner','/engine'].includes(req.url)){res.writeHead(404);res.end('{}');return;}
   const scope=await authorized(req,req.url==='/engine');if(!scope){res.writeHead(401);res.end('{"error":"Runner authentication required"}');return;}
   let bytes=Buffer.alloc(0);for await(const chunk of req){bytes=Buffer.concat([bytes,chunk]);if(bytes.length>128000){res.writeHead(413);res.end('{}');return;}}
   const body=JSON.parse(bytes.toString());
   if(req.url==='/engine'){
    const schema=require('./pipeline-device-local.schema.json');if(!body||Object.keys(body).join(',')!==schema.required.join(','))throw Error('Closed engine update required');
    const result=await upgrade(body.sourceRoot);res.writeHead(200);res.end(JSON.stringify(result));return;
   }
   const result=runtime?.active?await runtime.dispatch({operation:scope,body}):Response.json({error:'Original Pipeline device authority unavailable'},{status:503});res.writeHead(result.status);res.end(Buffer.from(await result.arrayBuffer()));
  }catch{if(!res.headersSent)res.writeHead(409);res.end('{"error":"Original device operation requires inspection"}');}
 });
 server.requestTimeout=30000;server.headersTimeout=10000;
 const sockets=new WebSocket.WebSocketServer({noServer:true,maxPayload:128000});
 server.on('upgrade',(req,socket,head)=>{void(async()=>{
  const request=nativeRequest(req),allowed=await protocol.runnerConnectionAttachment(request,env);
  if(closing||!runtime?.active){socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');socket.destroy();return;}
  if(req.method!=='GET'||!req.url.startsWith('/api/pipeline/runner/connection?')||allowed instanceof Response){socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');socket.destroy();return;}
  sockets.handleUpgrade(req,socket,head,ws=>{void runtime.acceptRunner(request,ws).catch(()=>ws.close(1011,'Reconnect original device'));});
 })().catch(()=>socket.destroy());});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,()=>{fs.chmodSync(socketPath,0o600);resolve();});});publishEndpoint();
 async function stop(){if(closing)return;closing=true;bridge.stop();await transfers.stop();await restoring?.catch(()=>{});await upgradePending?.catch(()=>{});server.close();for(const ws of sockets.clients)ws.close(1012,'Original device stopping');await runtime?.close();enginePin();for(const pin of retainedEnginePins)pin();control.close();unpin();}
 for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{void stop().catch(()=>{setImmediate(()=>process.exit(1));});});
}
main().catch(()=>{console.error('Original Pipeline device service requires inspection; authority and custody preserved');setImmediate(()=>process.exit(1));});
