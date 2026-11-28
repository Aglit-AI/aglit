import fs from 'node:fs';
import path from 'node:path';

/** One bounded, loopback-only debugger attachment to the already-proved original
 * supervisor. Never return values, credentials, source text or arbitrary scopes. */
export async function inspectNativeObserver(profile:string,processes:any[],generations:any[]){
 const roots=generations.map(g=>processes.find(p=>p.pid===g.pid)?.ppid);
 const expected=fs.realpathSync(path.join(path.dirname(profile),'application','Aglit AI.exe')).toLowerCase();
 const parents=processes.filter(p=>roots.includes(p.pid));
 const candidates=parents.filter(p=>{try{return fs.realpathSync(p.executablePath).toLowerCase()===expected&&p.commandLine?.includes('--aglit-runtime-supervisor')}catch{return false}});
 if(candidates.length!==1)return {unavailable:'original-supervisor-not-found',parents:parents.length,pathMatches:parents.map(p=>{try{return fs.realpathSync(p.executablePath).toLowerCase()===expected}catch{return false}}),supervisorArguments:parents.map(p=>!!p.commandLine?.includes('--aglit-runtime-supervisor'))};
 const pid=candidates[0].pid;
 const endpoint='http://127.0.0.1:9229/json/list';
 const journal=path.join(profile,'development-observer.json'),journalStat=fs.lstatSync(journal);
 if(!journalStat.isFile()||journalStat.isSymbolicLink()||journalStat.nlink!==1||journalStat.size>4096)return {unavailable:'original-inspector-journal-required'};
 const intent=JSON.parse(fs.readFileSync(journal,'utf8'));
 if(intent.kind!=='aglit-development-observer-v1'||intent.state!=='started'||intent.pid!==pid||intent.createdAt!==candidates[0].createdAt)return {unavailable:'original-inspector-instance-required'};
 let targets:any[]=[];
 for(let n=0;n<30;n++){
  targets=await fetch(endpoint,{signal:AbortSignal.timeout(500)}).then(r=>r.json(),()=>[]) as any[];
  if(targets.some(t=>t.webSocketDebuggerUrl))break;
  await new Promise(r=>setTimeout(r,100));
 }
 const url=targets.find(t=>t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
 if(!url)return {unavailable:'inspector-not-started'};
 const socket=new WebSocket(url);await new Promise<void>((resolve,reject)=>{socket.addEventListener('open',()=>resolve(),{once:true});socket.addEventListener('error',()=>reject(Error('Native inspector unavailable')),{once:true});});
 let sequence=0,owned=false;const pending=new Map<number,any>(),breakpoints=new Map<string,string>(),notes:any[]=[],scripts=new Map<string,string>();const report:any={notes};
 const call=(method:string,params:object={})=>new Promise<any>((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error('Bounded inspector command expired'));},4000);pending.set(id,{resolve:(value:any)=>{clearTimeout(timer);resolve(value)},reject:(value:any)=>{clearTimeout(timer);reject(value)}});socket.send(JSON.stringify({id,method,params}));});
 let settled!:()=>void;const observed=new Promise<void>(resolve=>{settled=resolve;});
 socket.addEventListener('message',event=>{
  const message=JSON.parse(String(event.data));
  if(message.id){const item=pending.get(message.id);if(item){pending.delete(message.id);message.error?item.reject(Error('Native inspector command denied')):item.resolve(message.result)};return;}
  if(message.method==='Debugger.scriptParsed'){scripts.set(message.params.scriptId,message.params.url);return;}
  if(message.method!=='Debugger.paused')return;
  void(async()=>{
   const data=message.params,frame=data.callFrames?.find((f:any)=>f.functionName.includes('observeCustomerRuntimeSessionJob'));
   try{
    if(data.reason==='exception'){
     const names=data.callFrames.map((f:any)=>f.functionName).join(' ');
     if(/observeCustomerRuntimeSessionJob|runtimeJobHandle|acquireCustomerRuntimeWorker|createCustomerWindowsGuestModelWorker|refresh/.test(names)||data.callFrames.some((f:any)=>/customer-windows-guest-worker|customer-windows-guest-models/.test(scripts.get(f.location.scriptId)||f.url||''))){
      notes.push({stage:'exception',name:data.data?.className,frames:data.callFrames.slice(0,5).map((f:any)=>({function:f.functionName,line:f.location.lineNumber+1,file:path.basename(scripts.get(f.location.scriptId)||f.url||'')}))});if(notes.length>=12)settled();
     }
     return;
    }
    if(!frame)return;
    for(const id of data.hitBreakpoints??[]){const stage=breakpoints.get(id);if(!stage)continue;
     const expressions:Record<string,string>={entry:'({closing:this.isClosing,standby:this.isStandby,sdkPort:this.options.stableMainPort})',response:'({status:response.status,body:!!response.body})',scope:'({keys:Object.keys(scope3),kind:scope3.kind,state:scope3.state,sessionMatches:scope3.sessionId===sessionId})',records:'({records:records.length,matching:records.filter(r=>r.record.employeeId===employeeId&&r.record.sessionId===sessionId).length})',final:'({state:observeCustomerRuntimeJob(records,employeeId,sessionId,generations,isPidAlive).state,generations:generations.length})'};
     const result=await call('Debugger.evaluateOnCallFrame',{callFrameId:frame.callFrameId,expression:expressions[stage],returnByValue:true});notes.push({stage,value:result.result?.value,error:!!result.exceptionDetails});
    }
   }finally{await call('Debugger.resume').catch(()=>{});}
  })().catch(()=>settled());
 });
 try{
  const identity=await call('Runtime.evaluate',{expression:'process.pid',returnByValue:true});if(identity.result?.value!==pid)return {unavailable:'inspector-owner-mismatch'};owned=true;
  await call('Debugger.enable');await call('Debugger.setPauseOnExceptions',{state:'all'});
  let liveSource:string|undefined,liveScript:string|undefined;
  report.scripts=[...scripts.values()].filter(value=>/runtime.*supervisor/i.test(value)).map(value=>path.basename(value)).slice(0,12);
  for(const [id,url]of [...scripts.entries()].filter(([,url])=>/runtime.*supervisor.*\.js$/i.test(url)).slice(0,8)){
   const candidate=await call('Debugger.getScriptSource',{scriptId:id});const text=candidate.scriptSource;
   if(typeof text==='string'&&text.length<48*1024*1024&&text.includes('async observeCustomerRuntimeSessionJob(sessionId)')){liveSource=text;liveScript=id;break;}
  }
  if(!liveSource||!liveScript)throw Error('Live original observer script required');
  const method=liveSource.indexOf('async observeCustomerRuntimeSessionJob(sessionId)');
  const markers:Record<string,string>={entry:'if (this.isClosing || this.isStandby',response:'if (!response.ok || !response.body)',records:'const generations = await Promise.all',final:'return observeCustomerRuntimeJob(records'};
  report.breakpoints=[];
  for(const [stage,marker]of Object.entries(markers)){const index=liveSource.indexOf(marker,method);if(index<method||index>method+10000)throw Error('Live native observer diagnostic marker changed');const lineNumber=liveSource.slice(0,index).split('\n').length-1;const result=await call('Debugger.setBreakpoint',{location:{scriptId:liveScript,lineNumber}});breakpoints.set(result.breakpointId,stage);report.breakpoints.push({stage,line:result.actualLocation?.lineNumber+1});}
  const brokerFile=path.join(profile,'customer-model-transport.json'),brokerStat=fs.lstatSync(brokerFile);
  if(!brokerStat.isFile()||brokerStat.isSymbolicLink()||brokerStat.nlink!==1||brokerStat.size>16384)throw Error('Original diagnostic model connection required');
  const broker=JSON.parse(fs.readFileSync(brokerFile,'utf8'));
  if(broker.baseUrl!=='http://127.0.0.1:49281'||!/^[a-f0-9]{64}$/.test(broker.token))throw Error('Fixed diagnostic model endpoint required');
  const metadata=fetch('http://127.0.0.1:49281/health',{headers:{authorization:'Bearer '+broker.token},signal:AbortSignal.timeout(15000)}).then(async response=>{report.metadataStatus=response.status;await response.body?.cancel();},()=>{report.metadataUnavailable=true;});
  await Promise.race([observed,new Promise(r=>setTimeout(r,30000))]);await metadata;return report;
 }finally{
  if(owned){await call('Debugger.setPauseOnExceptions',{state:'none'}).catch(()=>{});for(const breakpointId of breakpoints.keys())await call('Debugger.removeBreakpoint',{breakpointId}).catch(()=>{});const cleanup=await call('Runtime.evaluate',{expression:"(()=>{const inspector=process.getBuiltinModule('inspector');if(typeof inspector?.close!=='function')return false;setTimeout(()=>inspector.close(),25);return true;})()",returnByValue:true}).catch(()=>undefined);report.closeRequested=cleanup?.result?.value===true;await call('Debugger.resume').catch(()=>{});await new Promise(r=>setTimeout(r,100));}
  socket.close();
  if(owned){for(let n=0;n<20;n++){report.closed=!(await fetch(endpoint,{signal:AbortSignal.timeout(500)}).then(()=>true,()=>false));if(report.closed)break;await new Promise(r=>setTimeout(r,100));}}
  if(owned&&report.closed){const current=fs.lstatSync(journal);if(current.ino===journalStat.ino&&current.dev===journalStat.dev){intent.state='closed';fs.writeFileSync(journal,JSON.stringify(intent));}}
 }
}
