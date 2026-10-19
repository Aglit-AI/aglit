'use strict';
const {openPipelineDeviceStorage}=require('./pipeline-device-storage.cjs');

/** Runs the unchanged Pipeline state machine behind one device-owned queue. */
function createPipelineDeviceRuntime({directory,PipelineState,env}){
 const opened=openPipelineDeviceStorage({directory}),sockets=new Map(),background=new Set();
 let state,tail=Promise.resolve(),queued=0,active=false,closing=false;
 function serial(work){
  if(closing||queued>=128)return Promise.reject(Error('Pipeline device service is unavailable or busy'));
  queued++;
  const execute=async()=>{try{return await work();}finally{while(background.size)await Promise.allSettled([...background]);}};
  const result=tail.then(execute,execute);tail=result.then(()=>{},()=>{});
  return result.finally(()=>{queued--;});
 }
 const ctx={storage:opened.storage,
  getWebSockets(tag){return [...sockets].filter(([socket,tags])=>socket.readyState===1&&(!tag||tags.includes(tag))).map(([socket])=>socket);},
  acceptWebSocket(socket,tags=[]){if(sockets.has(socket))throw Error('Runner socket already accepted');sockets.set(socket,[...tags]);},
  waitUntil(work){const pending=Promise.resolve(work);background.add(pending);void pending.then(()=>background.delete(pending),()=>background.delete(pending));},
 };
 function admitUpgrade(source){
  if(!active||closing||background.size)throw Error('Wait for current device work before updating the engine');
  const admitted=opened.storage.sql.exec("SELECT 1 FROM jobs WHERE json_extract(data,'$.action')='resource-release' AND json_extract(data,'$.resourceId')='public-worker' AND json_extract(data,'$.listenerUpdateOnly')=1 AND json_extract(data,'$.sha')=? AND state='succeeded' AND COALESCE(json_extract(data,'$.listenerPlatform'),'mac')='mac' AND json_extract(data,'$.listenerUpdate.state')='verified' AND json_extract(data,'$.listenerUpdate.version')=2 AND json_extract(data,'$.listenerUpdate.source')=json_extract(data,'$.sha') AND json_extract(data,'$.listenerUpdate.deviceId')='6274c588cc041450' AND json_extract(data,'$.listenerUpdate.physicalHost')='allens-macbook-pro.tailnet.ts.net' LIMIT 1",source).toArray();
  if(!admitted.length)throw Error('A verified original Mac listener update is required before adopting its engine');
 }
 const unavailable=()=>Response.json({error:'Pipeline device service is not active'},{status:503});
 function wrapSocket(socket){
  let attachment;
  const wrapped={get readyState(){return socket.readyState;},send:value=>socket.send(value),close:(code,reason)=>socket.close(code,reason),
   serializeAttachment(value){attachment=structuredClone(value);},deserializeAttachment(){return structuredClone(attachment);}};
  socket.on('message',(bytes,binary)=>{if(binary||bytes.length>128000)return socket.close(1008,'Invalid runner frame');
   const deadline=performance.now()+15000;
   void serial(()=>{if(performance.now()>deadline)return socket.close(1013,'Pipeline service busy; reconnect');return state.webSocketMessage(wrapped,bytes.toString());}).catch(()=>socket.close(1011,'Reconnect runner'));
  });
  socket.on('close',()=>sockets.delete(wrapped));
  socket.on('error',()=>{sockets.delete(wrapped);socket.close(1011,'Reconnect runner');});
  return wrapped;
 }
 return {
  // Import and verify the frozen source before creating the engine. No timer,
  // lease claim or build scheduling starts merely because the process exists.
  storage:opened.storage,
  initialize(){if(state||closing)throw Error('Pipeline device engine already initialized or closing');opened.storage.transactionSync(()=>{state=new PipelineState(ctx,env);});},
  initializeRecovery({held,verify,record}){
   if(state||active||closing||background.size)throw Error('Unactivated original runtime required');
   const p=held.plan,key='__device_engine_recovery:'+held.operationId;
   const {custody}=require('./pipeline-device-custody.cjs');
   let next,receipt;
   opened.storage.transactionSync(()=>{
    verify();
    const old=JSON.parse(opened.storage.sql.exec("SELECT value FROM _pipeline_values WHERE key='__device_engine'").one().value);
    if(old.source!==p.engineSource||old.sha256!==p.engineSha256||old.root!==p.previousTransportRoot||record.source!==p.source||record.sha256!==p.nextEngineSha256||record.root!==p.sourceRoot||opened.storage.sql.exec('SELECT 1 FROM _pipeline_values WHERE key=?',key).toArray().length)throw Error('Original maintenance engine compare-and-swap changed');
    if(JSON.stringify(custody(opened.storage.sql,held.operationId))!==JSON.stringify(p.activeCustody))throw Error('Original preactivation custody changed');
    if(opened.storage.sql.exec("SELECT 1 FROM jobs WHERE state IN ('running','dispatching') LIMIT 1").toArray().length||opened.storage.sql.exec('SELECT 1 FROM feature_leases WHERE expires_at>=? LIMIT 1',Date.now()).toArray().length||opened.storage.sql.exec('SELECT 1 FROM feature_holds LIMIT 1').toArray().length)throw Error('Original work is still active');
    next=new PipelineState(ctx,env);
    if(background.size||JSON.stringify(custody(opened.storage.sql,held.operationId,p.activeCustody.tables.map(t=>t.name)))!==JSON.stringify(p.activeCustody))throw Error('Engine constructor changed retained custody');
    receipt={version:1,kind:'published-pipeline-engine-recovery',operationId:held.operationId,previousSource:p.engineSource,previousEngineSha256:p.engineSha256,source:record.source,engineSha256:record.sha256,publicationJobId:p.publicationJobId,publicationDigest:p.publicationDigest,epoch:p.epoch,manifestHash:p.manifestHash,chain:p.chain,custodySha256:p.activeCustody.sha256,committedAt:Date.now()};
    opened.storage.sql.exec("UPDATE _pipeline_values SET value=? WHERE key='__device_engine'",JSON.stringify(record));
    opened.storage.sql.exec('INSERT INTO _pipeline_values(key,value) VALUES(?,?)',key,JSON.stringify(receipt));
   });
   state=next;return receipt;
  },
  activate(){if(!state||active||closing)throw Error('Verified original Pipeline engine required');active=true;opened.startAlarms(()=>serial(()=>state.alarm()));},
  get active(){return active&&!closing;},
  async dispatch(payload){if(!active||closing)return unavailable();const deadline=performance.now()+15000;return serial(()=>performance.now()>deadline?Response.json({error:'Pipeline queue wait expired; no operation admitted'},{status:503}):state.fetch(new Request('https://pipeline.internal/',{method:'POST',body:JSON.stringify(payload)})));},
  async admitUpgrade(source){return serial(async()=>admitUpgrade(source));},
  async upgrade({PipelineState:NextEngine,record}){return serial(async()=>{
   admitUpgrade(record.source);
   let next;await opened.storage.transaction(async tx=>{next=new NextEngine(ctx,env);await tx.put('__device_engine',record);});state=next;
  });},
  async acceptRunner(request,socket){if(!active||closing){socket.close(1013,'Pipeline service unavailable');return;}
   const wrapped=wrapSocket(socket);const rejected=await serial(()=>socket.readyState===1?state.acceptRunnerSocket(request,wrapped):undefined);
   if(rejected)socket.close(1008,'Runner authentication required');
  },
  async close(){if(closing)return;active=false;closing=true;opened.pauseAlarms();for(const socket of sockets.keys())socket.close(1012,'Reconnect original Pipeline service');
   await tail;await Promise.allSettled([...background]);opened.close();
  },
 };
}
module.exports={createPipelineDeviceRuntime};
