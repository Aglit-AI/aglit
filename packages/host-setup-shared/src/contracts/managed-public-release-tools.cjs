'use strict';
const schema=require('./managed-public-release-tools.schema.json');
const nativeProgram=require('./managed-public-release-tools-windows.cjs');
const FIXED_BODY=String.raw`
async function verifyManagedPublicReleaseTools(input){
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process'),http=require('node:http');
 const need=(value,message)=>{if(!value)throw Error(message);};
 const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
 need(['darwin','win32'].includes(process.platform)&&['desktop-app','host-app'].includes(input.package),'Supported managed Desktop runtime required');
 const windows=process.platform==='win32',nativeSource="__AGLIT_WINDOWS_NATIVE_SOURCE__";
 const ps=windows?path.join(process.env.SystemRoot||'','System32','WindowsPowerShell','v1.0','powershell.exe'):null;
 function native(value){
  const request={action:'inspect',contents:'',directory:false,expected:'',file:'',limit:1,pid:0,port:0,private:true,...value},nativeSha256='8fa67e8766ab357b8da7d3a43fefe7083f4e46c3f8912122585c84dab7d67628';
  need(hash(nativeSource)===nativeSha256,'Authored fixed native custody source required');
  const trampoline="$ErrorActionPreference='Stop';$e=[Console]::In.ReadToEnd()|ConvertFrom-Json;if((@($e.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'request,source'-or $e.source -isnot [string]-or $e.source.Length -gt 65536){throw 'Closed fixed custody capsule required'};$b=[Convert]::FromBase64String($e.source);$s=[Security.Cryptography.SHA256]::Create();try{$h=([BitConverter]::ToString($s.ComputeHash($b))).Replace('-','').ToLowerInvariant()}finally{$s.Dispose()};if($h -cne '"+nativeSha256+"'){throw 'Authored native source required'};$AglitManagedReleaseRequest=$e.request;& ([scriptblock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($b)))",encoded=Buffer.from(trampoline,'utf16le').toString('base64');
  need(path.isAbsolute(ps)&&encoded.length+ps.length+150<32766,'Bounded fixed native custody capsule required');
  try{return JSON.parse(cp.execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{input:JSON.stringify({source:Buffer.from(nativeSource).toString('base64'),request}),encoding:'utf8',timeout:15000,maxBuffer:Math.max(16384,Math.ceil(request.limit*4/3)+16384),windowsHide:true}));}catch{throw Error('Native managed release custody unavailable; preserve original intent');}
 }
 let nativeIdentity;
 if(windows){nativeIdentity=native({action:'identity'});need(input.expectedGuest&&nativeIdentity.sid===input.expectedGuest.sid&&nativeIdentity.hardwareId===input.expectedGuest.hardwareId&&nativeIdentity.model==='VirtualBox'&&path.isAbsolute(nativeIdentity.profile)&&path.isAbsolute(nativeIdentity.powershell),'Actual enrolled managed Windows guest differs');}
 else need(!Object.hasOwn(input,'expectedGuest')&&!Object.hasOwn(input,'observe'),'Managed Mac input differs');
 let deadline;const profile=windows?nativeIdentity.profile:path.join(os.homedir(),'Library/Application Support/Aglit AI'),ipc=path.join(profile,'ipc');
 function makeDirectory(file,existing=false){if(windows){if(existing&&fs.existsSync(file)){privatePath(file,true);return;}native({action:'mkdir',file,directory:true});privatePath(file,true);}else{try{fs.mkdirSync(file,{mode:0o700});}catch(error){if(!existing||error.code!=='EEXIST')throw error;}}}
 function previousAttempt(file){const original=JSON.parse(read(file));if(!windows)return original;need(typeof original.attemptId==='string'&&/^[a-f0-9-]{36}$/.test(original.attemptId),'Original managed verification intent required');const prefix=path.basename(file)+'.'+original.attemptId+'.',names=fs.readdirSync(path.dirname(file)).filter(name=>name.startsWith(prefix));need(names.length<=2048&&names.every(name=>/^[0-9]{6}\.json$/.test(name.slice(prefix.length))),'Bounded original verification journal required');names.sort();for(let i=0;i<names.length;i++)need(names[i]===prefix+String(i+1).padStart(6,'0')+'.json','Original verification journal has a gap');if(!names.length)return original;const latest=JSON.parse(read(path.join(path.dirname(file),names.at(-1))));need(latest.attemptId===original.attemptId,'Original verification journal owner differs');return latest;}
 function windowsTerminalCommand(shell,note,expected,marker){need(typeof shell==='string'&&/(^|[\\/])(powershell|pwsh|cmd)(\.exe)?$/i.test(shell),'Supported observed native Windows terminal shell required');const q=value=>"'"+value.replace(/'/g,"''")+"'",script="$ErrorActionPreference='Stop';$text=[IO.File]::ReadAllText("+q(note)+");[Console]::Write($text);if($text -cne "+q(expected)+"){exit 1};[Console]::WriteLine("+q(marker)+");[Console]::WriteLine('COMMAND_EXIT_STATUS=0');exit 0",args=' -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(script,'utf16le').toString('base64');return /(^|[\\/])(powershell|pwsh)(\.exe)?$/i.test(shell)?'& '+q(nativeIdentity.powershell)+args:'"'+nativeIdentity.powershell+'"'+args;}

 function privatePath(file,directory=false){if(windows){native({action:'inspect',file,directory,private:true});return fs.lstatSync(file);}const s=fs.lstatSync(file);need((directory?s.isDirectory():s.isFile())&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&0o077)&&fs.realpathSync(file)===file,'Original private SDK custody required');return s;}
 privatePath(ipc,true);
 function read(file,limit=1048576,privateMode=true){
  if(windows){const proof=native({action:'read',file,limit,private:privateMode}),bytes=Buffer.from(proof.bytesBase64,'base64');need(bytes.length===proof.bytes&&bytes.length>0&&bytes.length<=limit,'Native bounded file proof differs');return bytes;}
  const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&(!privateMode||!(s.mode&0o077))&&s.size>0&&s.size<=limit&&fs.realpathSync(file)===file,'Original bounded proof file required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const a=fs.fstatSync(fd);need(a.ino===s.ino&&a.dev===s.dev,'Proof file changed');const bytes=fs.readFileSync(fd),b=fs.fstatSync(fd),c=fs.lstatSync(file);need([a.ino,a.dev,a.size,a.mtimeMs,a.ctimeMs].join(':')===[b.ino,b.dev,b.size,b.mtimeMs,b.ctimeMs].join(':')&&c.ino===a.ino&&c.dev===a.dev,'Proof file changed');return bytes;}finally{fs.closeSync(fd);}
 }
 const keyBytes=read(path.join(profile,'app-rsa-key.pem'),65536),publicKey=crypto.createPublicKey(keyBytes),fingerprint=hash(publicKey.export({type:'spki',format:'der'}));
 if(windows){try{const privateKey=crypto.createPrivateKey(keyBytes),nonce=crypto.randomBytes(32);need(publicKey.asymmetricKeyType==='rsa'&&(publicKey.asymmetricKeyDetails?.modulusLength??0)>=2048&&crypto.verify('sha256',nonce,publicKey,crypto.sign('sha256',nonce,privateKey)),'Original managed private identity unavailable');}finally{keyBytes.fill(0);}}else keyBytes.fill(0);
 need(fingerprint===input.fingerprint,'Original enrolled device fingerprint differs');
 const sdkFile=path.join(ipc,'sdk-ipc.json'),sdkBytes=read(sdkFile,16384),sdk=JSON.parse(sdkBytes),origin=new URL(sdk.httpBaseUrl);
 need(origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname)&&!origin.username&&!origin.password&&!origin.search&&!origin.hash&&typeof sdk.token==='string'&&sdk.token.length>0&&sdk.token.length<=8192,'Existing loopback SDK required');
 function custody(){need(read(sdkFile,16384).equals(sdkBytes),'Original SDK custody changed');}
 async function request(route,body,base=origin,timeoutMs=30000){
  custody();const response=await fetch(new URL(route,base),{method:body===undefined?'GET':'POST',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(timeoutMs),redirect:'error'});
  const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;need(size<=2*1024**2,'Bounded SDK response required');chunks.push(Buffer.from(chunk));}custody();need(response.ok,'Supported SDK request denied ('+response.status+'); inspect original verification');return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }
 let generation;
 async function live(){
  const status=await request('/__aglit/deploy/status'),s=status.supervisor,g=s?.generations?.[s.activeGenerationId];
  need(status.success===true&&g&&g.status==='ready'&&Number.isSafeInteger(g.pid)&&g.pid>1&&Number.isSafeInteger(g.mainPort)&&g.mainPort>0&&g.mainPort<=65535,'Active original serving generation required');
  const inventory=await request('/__aglit/deploy/inventory'),row=inventory.generations?.find(v=>v.id===g.id);
  need(inventory.deviceId===input.deviceId&&inventory.activeGenerationId===g.id&&row?.live===true&&row.pid===g.pid&&/^[a-f0-9]{40}$/.test(row.gitCommit),'Original active device runtime differs');
  let nativeProcess;if(windows){const observed=native({action:'process',pid:g.pid,port:g.mainPort});nativeProcess={pid:observed.pid,birthDigest:observed.birthDigest,executableSha256:observed.executableSha256};need(nativeProcess.pid===g.pid&&/^[a-f0-9]{64}$/.test(nativeProcess.birthDigest)&&/^[a-f0-9]{64}$/.test(nativeProcess.executableSha256),'Actual native serving process differs');}else{const sockets=cp.execFileSync('/usr/sbin/lsof',['-n','-P','-a','-p',String(g.pid),'-iTCP:'+g.mainPort,'-sTCP:LISTEN','-Fp'],{encoding:'utf8',timeout:5000,maxBuffer:65536});need(sockets.split('\n').includes('p'+g.pid),'Active SDK runtime port owner differs');}
  const health=await request('/health',undefined,new URL('http://127.0.0.1:'+g.mainPort)),b=health.buildInfo;
  need(health.status==='ok'&&health.generationId===g.id&&b?.gitCommit===row.gitCommit&&b.dirty===false&&/^[a-f0-9]{64}$/.test(b.fingerprint),'Actual serving build identity differs');
  if(windows){const after=native({action:'process',pid:g.pid,port:g.mainPort});need(after.pid===nativeProcess.pid&&after.birthDigest===nativeProcess.birthDigest&&after.executableSha256===nativeProcess.executableSha256,'Native serving process changed during observation');}
  const value={generationId:g.id,pid:g.pid,mainPort:g.mainPort,sourceCommit:b.gitCommit,version:b.version??null,buildFingerprint:b.fingerprint,...(windows?{nativeProcess}:{})};
  if(input.package==='desktop-app'&&value.sourceCommit===input.source&&value.version===input.version)need(value.buildFingerprint===input.publicBuild.buildFingerprint,'Serving runtime differs from the actual inspected public build');
  if(generation)need(JSON.stringify(value)===JSON.stringify(generation),'Serving runtime changed during verification');return value;
 }
 // Public clients poll every five minutes. Only healthy original old runtimes
 // may wait; identity, authority and process mismatches fail immediately.
 const adoptionDeadline=Date.now()+10*60000;
 while(true){const observed=await live();if(input.observe){need(observed.generationId===input.observe.generationId&&(input.package==='host-app'||observed.sourceCommit===input.source&&observed.version===input.version),'Original observed serving generation differs; never create a replacement verification');generation=observed;break;}if(input.package==='host-app'||observed.sourceCommit===input.source&&observed.version===input.version){generation=observed;break;}need(Date.now()<adoptionDeadline,'Expected public release was not adopted within ten minutes');await new Promise(resolve=>setTimeout(resolve,15000));}
 deadline=Date.now()+4*60000;
 const suite=windows?'managed-windows-native-tools-v2':'managed-mac-native-tools-v2',checkNames=['computer-inventory','file-write','file-edit','file-readback','browser-control','browser-capture','download','terminal'];
 const complete=value=>value?.kind==='aglit-public-release-tools-v2'&&value.suite===suite&&value.state==='completed'&&value.sessionExecution==='not-dispatched'&&value.taskCompletion?.state==='completed'&&value.cleanup?.state==='completed'&&Array.isArray(value.executions)&&value.executions.some(execution=>execution.id===value.taskCompletion.executionId&&execution.tool==='p1_task'&&execution.action==='update'&&execution.state==='completed'&&/^[a-f0-9]{64}$/.test(execution.proofSha256)&&execution.proofSha256===value.taskCompletion.proofSha256)&&value.executions.some(execution=>execution.id===value.taskCompletion.readbackExecutionId&&execution.tool==='p1_task'&&execution.action==='get'&&execution.state==='completed'&&/^[a-f0-9]{64}$/.test(execution.proofSha256)&&execution.proofSha256===value.taskCompletion.readbackProofSha256)&&JSON.stringify(Object.keys(value.checks??{}).sort())===JSON.stringify([...checkNames].sort())&&new Set(checkNames.map(name=>value.checks[name]?.executionId)).size===checkNames.length&&checkNames.every(name=>{const check=value.checks[name];return check&&/^[a-f0-9]{64}$/.test(check.proofSha256)&&value.executions?.some(execution=>execution.id===check.executionId&&execution.state==='completed'&&execution.proofSha256===check.proofSha256);});
 const directory=path.join(ipc,'public-release-verification');
 if(!input.observe)makeDirectory(directory,true);privatePath(directory,true);
 const identity=[input.package,input.channel,input.receiptSha256,input.deviceId,generation.generationId];
 const legacy=path.join(directory,hash(JSON.stringify(identity))+'.json');
 if(fs.existsSync(legacy))need(JSON.parse(read(legacy)).state==='completed','Original earlier verification is unresolved; preserve its session and inspect before a new suite');
 const file=path.join(directory,hash(JSON.stringify([...identity,suite]))+'.json');
 if(fs.existsSync(file)){
  const previous=previousAttempt(file);need(complete(previous)&&previous.receiptSha256===input.receiptSha256&&JSON.stringify(previous.publicBuild)===JSON.stringify(input.publicBuild)&&JSON.stringify(previous.runtime)===JSON.stringify(generation),'Original verification is unresolved; inspect its real session/executions, do not replay');
  if(input.observe){need(previous.attemptId===input.observe.attemptId&&hash(JSON.stringify(previous))===input.observe.proofSha256,'Original retained verification receipt differs; never create a replacement');await live();}
  return previous;
 }
 // Observation never falls through to intent creation, even when the original
 // receipt disappeared. Its selector does not alter the retained receipt key.
 need(!input.observe,'Original retained verification receipt is missing; never create a replacement');
 const attempt={kind:'aglit-public-release-tools-v2',suite,checks:{},cleanup:{state:'attention'},attemptId:crypto.randomUUID(),state:'attention',package:input.package,channel:input.channel,receiptSha256:input.receiptSha256,publicBuild:input.publicBuild,deviceId:input.deviceId,deviceFingerprint:fingerprint,runtime:generation,startedAt:Date.now(),employeeId:null,sessionId:null,taskId:null,sessionExecution:'not-dispatched',executions:[]};
 if(windows)native({action:'create',file,contents:Buffer.from(JSON.stringify(attempt)+'\n').toString('base64')});else{const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,JSON.stringify(attempt)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
 let sequence=0;
 function save(){privatePath(file);if(windows){need(++sequence<=2048,'Bounded original verification journal required');native({action:'create',file:file+'.'+attempt.attemptId+'.'+String(sequence).padStart(6,'0')+'.json',contents:Buffer.from(JSON.stringify(attempt)+'\n').toString('base64')});return;}const temp=file+'.'+crypto.randomUUID();const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,JSON.stringify(attempt)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);}
 const unpack=value=>{const r=value?.result??value;let result=r?._meta?.result??r?.structuredContent;try{result??=JSON.parse(r?.content?.find(c=>c.type==='text')?.text);}catch{}return{raw:r,result};};
 async function tool(name,args,cleanup=false){
  need(Date.now()<(cleanup?cleanupDeadline:deadline),'Verification window expired; inspect original attempt');
  const id=crypto.randomUUID(),arguments_={...args,x_aglit_ai_tool_reason:'Checking release tools',x_aglit_ai_risk_score:0};
  const body={jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:arguments_},_meta:{sessionId:attempt.sessionId,conversationSessionId:attempt.sessionId,requestedToolExecutionId:id,useDesktopApprovals:true}};
  const execution={id,tool:name,action:args.action,requestSha256:hash(JSON.stringify(body)),attemptedAt:Date.now(),state:'attention'};attempt.executions.push(execution);save();
  await request('/agents/'+encodeURIComponent(attempt.employeeId)+'/tools/execute',body,origin,Math.max(1,Math.min(30000,(cleanup?cleanupDeadline:deadline)-Date.now())));
  // HTTP may acknowledge a deferred execution. Inspect only this exact real
  // canonical record until completion; never resend the mutation or trust 200.
  for(let probe=0;probe<30;probe++){
   need(Date.now()<(cleanup?cleanupDeadline:deadline),'Verification window expired; preserve exact execution');
   const candidates=[];
   for(const session of [path.join(profile,'agents',attempt.employeeId,'sessions',attempt.sessionId),path.join(profile,'sessions',attempt.sessionId)]){
    const dir=path.join(session,'tool-use');if(!fs.existsSync(dir))continue;need(!fs.lstatSync(session).isSymbolicLink()&&!fs.lstatSync(dir).isSymbolicLink(),'Canonical tool proof directory required');
    const names=fs.readdirSync(dir);need(names.length<=20000,'Bounded tool proof directory required');for(const name of names)if(name.endsWith('_'+id+'.json'))candidates.push(path.join(dir,name));
   }
   need(candidates.length<=1,'Ambiguous real persisted tool execution: '+id);
   if(candidates.length){
    const bytes=read(candidates[0],2*1024**2,false),record=JSON.parse(bytes),m=record.metadata;
    const responseId=record.response?._meta?.executionId;
    need(record.deviceId===input.deviceId&&m?.employeeId===attempt.employeeId&&(m.toolExecutionId===id||responseId===id)&&(m.toolExecutionId===undefined||m.toolExecutionId===id)&&(responseId===undefined||responseId===id)&&(m.id===undefined||m.id===id)&&(m.sessionId===undefined||m.sessionId===attempt.sessionId)&&record.request?.toolName===name&&JSON.stringify(record.request.arguments)===JSON.stringify(arguments_)&&Date.parse(record.timestamp)>=execution.attemptedAt&&Date.parse(record.timestamp)<=Date.now()+5000,'Real tool execution identity differs: '+id);
    need(record.isError!==true&&record.response?.isError!==true&&!['pending','pending_approval','PENDING_APPROVAL','rejected'].includes(m.approvalStatus),'Tool failed or requires original approval; inspect '+id);
    if(m.isExecuting===false&&record.response){execution.state='completed';execution.proofSha256=hash(bytes);execution.completedAt=Date.now();save();return {...unpack(record.response),execution};}
   }
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw Error('Exactly one completed real tool execution required; inspect '+id);
 }
 let cleanupDeadline=0,fixture,fixtureTimer,scope,scopeIdentity,browserStarted=false,browserTabKnown=false,computerStarted=false,terminalId;
 const ownedFiles=new Map();
 const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode,s.nlink].join(':');
 function holdOwned(file,expected){
  need(typeof file==='string'&&path.isAbsolute(file)&&file.length<=4096,'Native artifact path required');
  if(windows){const proof=native({action:'read',file,private:false,limit:expected.length+1}),bytes=Buffer.from(proof.bytesBase64,'base64');need(proof.birthtimeMs>=attempt.startedAt-1000&&bytes.equals(expected)&&proof.bytes===expected.length,'Actual new owned native artifact differs');ownedFiles.set(file,{native:proof});return hash(expected);}
  const original=fs.lstatSync(file);need(original.isFile()&&!original.isSymbolicLink()&&original.nlink===1&&original.uid===process.getuid()&&original.birthtimeMs>=attempt.startedAt-1000,'New owned release artifact required');
  const canonical=fs.realpathSync(file),fd=fs.openSync(canonical,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{need(stamp(fs.fstatSync(fd))===stamp(original),'Owned artifact occurrence changed');const bytes=Buffer.alloc(expected.length+1),count=fs.readSync(fd,bytes,0,bytes.length,0);need(count===expected.length&&bytes.subarray(0,count).equals(expected)&&stamp(fs.fstatSync(fd))===stamp(original)&&stamp(fs.lstatSync(file))===stamp(original),'Actual native artifact bytes differ');const old=ownedFiles.get(canonical);if(old)fs.closeSync(old.fd);ownedFiles.set(canonical,{fd,stamp:stamp(original)});return hash(expected);}catch(error){fs.closeSync(fd);throw error;}
 }
 function checked(name,response,details={}){attempt.checks[name]={executionId:response.execution.id,proofSha256:response.execution.proofSha256,...details};save();}
 async function schema(name,action){const response=await tool('p1_system',{action:'view_action_input_schema',tool_name:name,tool_action:action});need(response.raw?.content?.some(c=>c.type==='text'&&typeof c.text==='string'&&c.text.length>20),'Actual '+name+' action schema unavailable');}
 async function browserValue(code,title,cleanup=false){
  const prefix='aglit-release:'+attempt.attemptId+':'+crypto.randomUUID()+':';
  const response=await tool('p1_codex_browser',{action:'execute',code:'{ '+code+' nodeRepl.write('+JSON.stringify(prefix)+'+JSON.stringify(value)); }',title},cleanup);
  need(response.result?.success===true,'Native browser action failed');
  const blocks=(response.raw?.content??[]).filter(c=>c.type==='text'&&typeof c.text==='string'&&c.text.startsWith(prefix));need(blocks.length===1,'Exactly one native browser completion required; do not replay');
  return {...response,value:JSON.parse(blocks[0].text.slice(prefix.length).split(/\r?\n/,1)[0])};
 }
 try{
 const agents=await request('/agents'),list=Array.isArray(agents)?agents:agents.agents;
 need(Array.isArray(list)&&list.length>0&&list.length<=4096,'Bounded actual authorized agents required');const selected=windows?list.filter(agent=>agent?.id==='root-agent'):list;need(selected.length===1&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(selected[0].id),'One actual authorized managed root required');attempt.employeeId=selected[0].id;save();
 // The server assigns the new canonical session ID and persists its device owner.
 const created=await request('/chats/init',{employeeId:attempt.employeeId,context:'public-release-verification',remotelyInitiated:true,focus:false});
 need(created.success===true&&created.employeeId===attempt.employeeId&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(created.sessionId),'Actual new canonical verification chat required');attempt.sessionId=created.sessionId;save();
 const title=await tool('p1_system',{action:'set_chat_title',title:'Verify public release tools',createTask:true});
 need(title.result?.success===true&&typeof title.result.taskId==='string','Actual linked verification task required');attempt.taskId=title.result.taskId;save();
 const task=await tool('p1_task',{action:'get',taskId:attempt.taskId});
 need(task.result?.success===true&&task.result.task?.id===attempt.taskId&&task.result.task.chatTarget?.deviceId===input.deviceId&&task.result.task.chatTarget?.employeeId===attempt.employeeId&&task.result.task.chatTarget?.sessionId===attempt.sessionId&&!['paused','completed','failed','cancelled'].includes(task.result.task.status)&&!task.result.task.pauseUntil,'Actual linked task/device/chat differs');
 const nativeSchema=await tool('p1_system',{action:'view_action_input_schema',tool_name:'p1_codex_computer',tool_action:'execute'});
 need(nativeSchema.raw?.content?.some(c=>c.type==='text'&&typeof c.text==='string'&&c.text.length>20),'Actual native computer action schema unavailable');
 computerStarted=true;
 const computer=await tool('p1_codex_computer',{action:'execute',code:'await cua.getState();',title:'Inspect native computer availability'});
 need(computer.result?.success===true,'Native computer transport failed');
 const inventories=[];
 for(const block of computer.raw?.content??[]){
  if(block.type!=='text'||typeof block.text!=='string'||block.text.length>2*1024**2)continue;
  let state;try{state=JSON.parse(block.text);}catch{continue;}
  if(!state||Object.keys(state).sort().join(',')!=='apps,browsers')continue;
  need(Array.isArray(state.apps)&&state.apps.length>0&&state.apps.length<=4096&&Array.isArray(state.browsers)&&state.browsers.length<=128,'Bounded actual native inventory required');
  need(state.apps.every(app=>app&&Object.keys(app).sort().join(',')==='displayName,id,isRunning'&&typeof app.id==='string'&&app.id.length>0&&app.id.length<=2048&&typeof app.displayName==='string'&&app.displayName.length>0&&app.displayName.length<=512&&typeof app.isRunning==='boolean')&&state.apps.some(app=>app.isRunning)&&new Set(state.apps.map(app=>app.id)).size===state.apps.length,'Actual running native app inventory required');
  inventories.push(hash(block.text));
 }
 need(inventories.length===1,'Actual native inventory JSON required; API documentation is not inventory');attempt.computerInventorySha256=inventories[0];checked('computer-inventory',computer,{inventorySha256:inventories[0]});
 await schema('p1_terminal','open');
 terminalId='aglit-release-'+attempt.attemptId;
 const opened=await tool('p1_terminal',{action:'open',windowId:terminalId,name:'Public release verification'});
 need(opened.result?.windowId===terminalId,'Owned native terminal was not opened');
 // Terminal history can create an ownerless global shell beside the actual
 // transcript. Fresh scoped chats always use the deterministic agent path.
 const session=path.join(profile,'agents',attempt.employeeId,'sessions',attempt.sessionId),sessionStat=fs.lstatSync(session);if(windows)privatePath(session,true);else need(sessionStat.isDirectory()&&!sessionStat.isSymbolicLink()&&sessionStat.uid===process.getuid()&&fs.realpathSync(session)===session,'Original canonical session custody required');
 const artifacts=path.join(session,'artifacts');makeDirectory(artifacts,true);
 const artifactStat=fs.lstatSync(artifacts);if(windows)privatePath(artifacts,true);else need(artifactStat.isDirectory()&&!artifactStat.isSymbolicLink()&&artifactStat.uid===process.getuid()&&fs.realpathSync(artifacts)===artifacts,'Canonical session artifact directory required');
 scope=path.join(artifacts,'public-release-'+attempt.attemptId);makeDirectory(scope);privatePath(scope,true);scopeIdentity=windows?native({action:'inspect',file:scope,directory:true}):fs.lstatSync(scope);
 attempt.artifactScope=scope;save();
 const note=path.join(scope,'release-note.txt'),before='AGLIT_FILE_'+attempt.attemptId+'_created\n',after='AGLIT_FILE_'+attempt.attemptId+'_edited\n';
 await schema('p1_file','write');
 const written=await tool('p1_file',{action:'write',file_path:note,content:before});
 need(written.raw?._meta?.filePath===note&&written.raw?._meta?.sessionId===attempt.sessionId&&written.raw?._meta?.windowId===terminalId,'Actual file write scope differs');checked('file-write',written,{sha256:holdOwned(note,Buffer.from(before))});
 await schema('p1_file','update');
 const edited=await tool('p1_file',{action:'update',file_path:note,old_string:before.trim(),new_string:after.trim(),expected_replacements:1,expected_current_sha256:hash(before),open_in_ide:false});
 need(edited.raw?._meta?.filePath===note&&edited.raw?._meta?.sessionId===attempt.sessionId&&edited.raw?._meta?.windowId===terminalId,'Actual file edit scope differs');checked('file-edit',edited,{sha256:holdOwned(note,Buffer.from(after))});
 await schema('p1_file','view');
 const viewed=await tool('p1_file',{action:'view',file_path:note,max_lines:10,open_in_ide:false}),inspection=viewed.raw?._meta?.inspectionReceipt;
 need(inspection?.version===1&&inspection.toolExecutionId===viewed.execution.id&&inspection.sessionId===attempt.sessionId&&inspection.originalFilePath===note&&inspection.originalSha256===hash(after)&&inspection.originalBytes===Buffer.byteLength(after)&&inspection.delivery==='text'&&viewed.raw?._meta?.continuation?.isPartial===false&&viewed.raw?.content?.some(c=>c.type==='text'&&c.text.includes(after.trim())),'Backend file inspection did not prove actual edited bytes');checked('file-readback',viewed,{sha256:inspection.originalSha256});
 const nonce=attempt.attemptId,download=Buffer.from('AGLIT_DOWNLOAD_'+nonce+'\n'),basePath='/'+nonce,downloadPath=basePath+'/release-download.txt';
 const html='<!doctype html><meta charset="utf-8"><title>Aglit release verification</title><h1>Aglit release verification</h1><label for="release-note">Release note</label><input id="release-note"><button id="apply-note">Apply check</button><p><output id="result">Waiting for check</output></p><a id="download" href="'+downloadPath+'" download="aglit-release-'+nonce+'.txt">Download check file</a><script nonce="'+nonce+'">document.getElementById("apply-note").addEventListener("click",()=>{document.getElementById("result").textContent=document.getElementById("release-note").value;});</script>';
 let fixtureOrigin;
 fixture=http.createServer((request,response)=>{
  if(!fixtureOrigin||request.method!=='GET'||request.headers.host!==new URL(fixtureOrigin).host||![basePath,downloadPath].includes(request.url)){response.writeHead(404);response.end();return;}
  response.setHeader('Cache-Control','no-store');response.setHeader('X-Content-Type-Options','nosniff');
  if(request.url===downloadPath){response.setHeader('Content-Type','text/plain');response.setHeader('Content-Disposition','attachment; filename="aglit-release-'+nonce+'.txt"');response.end(download);return;}
  response.setHeader('Content-Type','text/html; charset=utf-8');response.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'nonce-"+nonce+"'; base-uri 'none'; frame-ancestors 'none'");response.end(html);
 });
 fixture.requestTimeout=5000;fixture.headersTimeout=5000;fixture.keepAliveTimeout=500;
 await new Promise((resolve,reject)=>{fixture.once('error',reject);fixture.listen(0,'127.0.0.1',resolve);});fixtureOrigin='http://127.0.0.1:'+fixture.address().port;
 fixtureTimer=setTimeout(()=>{fixture.closeAllConnections();fixture.close();},Math.max(1,deadline-Date.now()));fixtureTimer.unref();
 await schema('p1_codex_browser','execute');browserStarted=true;
 const browser=await tool('p1_codex_browser',{action:'execute',code:'var aglitReleaseBrowser = await cua.getBrowser({id:"chrome"});',title:'Read installed native browser API'});
 need(browser.result?.success===true&&browser.raw?.content?.some(c=>c.type==='text'&&c.text.includes('createBrowserTab')),'Actual native browser API documentation unavailable');
 const tab=await tool('p1_codex_browser',{action:'execute',code:'var aglitReleaseTab = await cua.createBrowserTab("chrome",'+JSON.stringify(fixtureOrigin+basePath)+',{sessionName:'+JSON.stringify('🔎 '+attempt.taskId+' · Release sanity')+'});',title:'Open owned release verification tab'});
 need(tab.result?.success===true,'Native release tab creation failed');browserTabKnown=true;
 need(tab.raw?.content?.some(c=>c.type==='text'&&c.text.includes('playwright')&&c.text.includes('downloadMedia')),'Native browser control/download API documentation unavailable');
 const observed=await browserValue('const value = {tabId:aglitReleaseTab.id,...await aglitReleaseTab.playwright.evaluate(() => ({url:location.href,title:document.title,input:document.querySelector("#release-note")?.tagName,button:document.querySelector("#apply-note")?.textContent,download:document.querySelector("#download")?.href}))};','Inspect owned rendered release controls');
 need(typeof observed.value.tabId==='string'&&observed.value.tabId.length>0&&observed.value.url===fixtureOrigin+basePath&&observed.value.title==='Aglit release verification'&&observed.value.input==='INPUT'&&observed.value.button==='Apply check'&&observed.value.download===fixtureOrigin+downloadPath,'Actual owned browser controls differ');attempt.browserTabId=observed.value.tabId;save();
 const browserMarker='AGLIT_BROWSER_'+nonce;
 const controlled=await browserValue('await aglitReleaseTab.playwright.locator("#release-note").fill('+JSON.stringify(browserMarker)+',{}); await aglitReleaseTab.playwright.locator("#apply-note").click({}); const value = {tabId:aglitReleaseTab.id,...await aglitReleaseTab.playwright.evaluate(() => ({url:location.href,input:document.querySelector("#release-note").value,result:document.querySelector("#result").textContent}))};','Fill and apply release verification control');
 need(controlled.value.tabId===attempt.browserTabId&&controlled.value.url===fixtureOrigin+basePath&&controlled.value.input===browserMarker&&controlled.value.result===browserMarker,'Native browser fill/click outcome differs');checked('browser-control',controlled,{tabId:attempt.browserTabId,resultSha256:hash(browserMarker)});
 await schema('p1_codex_browser','capture');
 const captured=await tool('p1_codex_browser',{action:'capture',target_variable:'aglitReleaseTab'}),imageUri=captured.result?.imageAssetUri;
 need(captured.result?.success===true&&captured.result?.tabId===attempt.browserTabId&&captured.result?.streamId===attempt.browserTabId&&typeof imageUri==='string','Original owned browser screenshot binding unavailable');
 // Canonical audit storage strips inline base64. Read only the backend-retained
 // original image in this exact native capture's agent/session/tab directory.
 const imagePrefix='/session-assets/'+encodeURIComponent(attempt.employeeId)+'/'+encodeURIComponent(attempt.sessionId)+'/native-control/browser/'+encodeURIComponent(attempt.browserTabId)+'/';
 need(imageUri.startsWith(imagePrefix)&&/^[a-f0-9]{64}\.(png|jpg)$/.test(imageUri.slice(imagePrefix.length)),'Canonical owned capture artifact required');
 const imageDirectory=path.join(session,'native-control','browser',attempt.browserTabId);
 for(const directory of [path.join(session,'native-control'),path.join(session,'native-control','browser'),imageDirectory])privatePath(directory,true);
 const imageFile=path.join(imageDirectory,imageUri.slice(imagePrefix.length)),imageBefore=fs.lstatSync(imageFile);
 need(imageBefore.nlink===1&&imageBefore.birthtimeMs>=captured.execution.attemptedAt-1000&&imageBefore.mtimeMs<=captured.execution.completedAt+5000,'Original fresh native capture occurrence required');
 const imageBytes=read(imageFile,10*1024**2);
 need(stamp(fs.lstatSync(imageFile))===stamp(imageBefore)&&(imageFile.endsWith('.png')?imageBytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):imageBytes[0]===255&&imageBytes[1]===216&&imageBytes[2]===255&&imageBytes[imageBytes.length-2]===255&&imageBytes[imageBytes.length-1]===217),'Actual retained native screenshot bytes differ');
 for(const directory of [path.join(session,'native-control'),path.join(session,'native-control','browser'),imageDirectory])privatePath(directory,true);
 checked('browser-capture',captured,{tabId:attempt.browserTabId,imageSha256:hash(imageBytes),imageBytes:imageBytes.length,imageAssetUri:imageUri});
 const downloaded=await browserValue('const savedPath = await aglitReleaseTab.playwright.locator("#download").downloadMedia({timeoutMs:15000}); const value = {tabId:aglitReleaseTab.id,savedPath};','Download owned release check file');
 need(downloaded.value.tabId===attempt.browserTabId,'Native download tab differs');checked('download',downloaded,{sha256:holdOwned(downloaded.value.savedPath,download),bytes:download.length,path:downloaded.value.savedPath});
 await schema('p1_terminal','type');
 const shellQuote=value=>"'"+value.replace(/'/g,"'\\''")+"'",marker='AGLIT_RELEASE_'+hash(JSON.stringify([input.source,input.version,nonce])).slice(0,32);
 const command=windows?windowsTerminalCommand(opened.result.shell,note,after,marker):"cat "+shellQuote(note)+"; test \"$(cat "+shellQuote(note)+")\" = "+shellQuote(after.trim())+"; aglit_status=$?; printf '%s\\n' "+shellQuote(marker)+"; printf 'COMMAND_EXIT_STATUS=%s\\n' \"$aglit_status\"";
 const typed=await tool('p1_terminal',{action:'type',windowId:terminalId,text:command,submit_command:true});need(typed.result?.windowId===terminalId,'Owned native terminal input scope differs');
 let verified;
 for(let i=0;i<5;i++){
  const view=await tool('p1_terminal',{action:'view',windowId:terminalId}),r=view.result,output=(typeof r?.output==='string'?r.output:typeof r?.stdout==='string'?r.stdout:'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
  if(r?.windowId===terminalId&&r.processStatus==='idle'&&r.isProcessRunning===false&&output.split('\n').includes(after.trim())&&output.split('\n').includes(marker)&&/^COMMAND_EXIT_STATUS=0$/m.test(output)){verified=view;break;}
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 need(verified,'Actual native terminal edited-file output/exit status unconfirmed');checked('terminal',verified,{windowId:terminalId,fileSha256:hash(after),markerSha256:hash(marker)});
 await live();
 }finally{
  cleanupDeadline=Date.now()+60000;
  const failures=[];
  async function clean(name,operation){try{await operation();}catch{failures.push(name);}}
  if(browserStarted){
   if(browserTabKnown)await clean('browser-tab',async()=>{const closed=await browserValue('const tabId=aglitReleaseTab.id; await aglitReleaseTab.close(); const value={closedTabId:tabId};','Close owned release verification tab',true);need(!attempt.browserTabId||closed.value.closedTabId===attempt.browserTabId,'Owned browser tab closure differs');});
   await clean('browser-runtime',async()=>{const result=await tool('p1_codex_browser',{action:'close'},true);need(result.result?.success===true,'Owned browser runtime closure unconfirmed');});
  }
  if(computerStarted)await clean('computer-runtime',async()=>{const result=await tool('p1_codex_computer',{action:'close'},true);need(result.result?.success===true,'Owned native computer closure unconfirmed');});
  if(terminalId)await clean('terminal',async()=>{const closed=await tool('p1_terminal',{action:'close',windowId:terminalId},true);need(closed.raw?._meta?.sessionClosed===true&&closed.raw?._meta?.windowId===terminalId,'Owned native terminal closure unconfirmed');});
  if(fixtureTimer)clearTimeout(fixtureTimer);
  if(fixture)await clean('fixture',()=>new Promise((resolve,reject)=>{fixture.closeAllConnections();fixture.close(error=>error&&error.code!=='ERR_SERVER_NOT_RUNNING'?reject(error):resolve());}));
  for(const [file,held] of ownedFiles){if(windows){try{native({action:'remove',file,private:false,expected:held.native.stamp});need(!fs.existsSync(file),'Owned native artifact removal unconfirmed');}catch{failures.push('artifact');}continue;}try{need(stamp(fs.fstatSync(held.fd))===held.stamp&&stamp(fs.lstatSync(file))===held.stamp,'Owned file changed; preserve for inspection');fs.unlinkSync(file);need(!fs.existsSync(file),'Owned file removal unconfirmed');}catch{failures.push('artifact');}finally{fs.closeSync(held.fd);}}
  if(scope)await clean('artifact-scope',async()=>{if(windows){need(fs.readdirSync(scope).length===0,'Owned artifact scope is not empty; preserve it');native({action:'remove',file:scope,directory:true,expected:scopeIdentity.identity+'|'+scopeIdentity.securitySha256});need(!fs.existsSync(scope),'Owned artifact scope removal unconfirmed');return;}const current=fs.lstatSync(scope);need(current.isDirectory()&&!current.isSymbolicLink()&&current.dev===scopeIdentity.dev&&current.ino===scopeIdentity.ino&&current.uid===scopeIdentity.uid&&current.mode===scopeIdentity.mode&&fs.readdirSync(scope).length===0,'Owned artifact scope changed; preserve for inspection');fs.rmdirSync(scope);});
  attempt.cleanup={state:failures.length?'attention':'completed',completedAt:Date.now(),...(failures.length?{failed:failures}:{})};save();
 }
 need(attempt.cleanup.state==='completed','Owned release check cleanup incomplete; inspect original resources');
 need(checkNames.every(name=>attempt.checks[name]),'Required native tool check incomplete');
 await live();
 // This SDK-only chat never launches a model/provider run. Resolve only its
 // exact fresh linked task after all tool proof and resource cleanup passed.
 deadline=Date.now()+60000;
 await schema('p1_task','update');
 const currentTask=await tool('p1_task',{action:'get',taskId:attempt.taskId}),current=currentTask.result?.task;
 need(currentTask.result?.success===true&&current?.id===attempt.taskId&&current.chatTarget?.deviceId===input.deviceId&&current.chatTarget?.employeeId===attempt.employeeId&&current.chatTarget?.sessionId===attempt.sessionId&&current.status==='active'&&!current.pauseUntil&&!current.latestRunId&&!current.latestRunExecution,'Original verification task changed or acquired a run; preserve it');
 const completed=await tool('p1_task',{action:'update',taskId:attempt.taskId,status:'completed',resolution:'completed',resolutionNote:'Verified '+suite+' for '+input.package+' '+input.version+' at '+input.source+'; all required tool executions and owned-resource cleanup passed in session '+attempt.sessionId+'. No provider run was dispatched.'});
 need(completed.result?.success===true&&completed.result.task?.id===attempt.taskId&&completed.result.task?.status==='completed','Original verification task completion unconfirmed');
 const finalTask=await tool('p1_task',{action:'get',taskId:attempt.taskId});
 need(finalTask.result?.success===true&&finalTask.result.task?.id===attempt.taskId&&finalTask.result.task?.status==='completed'&&!finalTask.result.task?.latestRunId&&!finalTask.result.task?.latestRunExecution,'Original completed verification task/readback differs');
 await live();
 attempt.taskCompletion={state:'completed',executionId:completed.execution.id,proofSha256:completed.execution.proofSha256,readbackExecutionId:finalTask.execution.id,readbackProofSha256:finalTask.execution.proofSha256};
 attempt.state='completed';attempt.completedAt=Date.now();save();need(complete(attempt),'Full native release proof required');return attempt;
}
`;
const FIXED_SOURCE=FIXED_BODY.replace('"__AGLIT_WINDOWS_NATIVE_SOURCE__"',JSON.stringify(nativeProgram));
const managedMacSuite='managed-mac-native-tools-v2',managedWindowsSuite='managed-windows-native-tools-v2';
const checkTools=Object.freeze({'computer-inventory':['p1_codex_computer','execute'],'file-write':['p1_file','write'],'file-edit':['p1_file','update'],'file-readback':['p1_file','view'],'browser-control':['p1_codex_browser','execute'],'browser-capture':['p1_codex_browser','capture'],download:['p1_codex_browser','execute'],terminal:['p1_terminal','view']});
const managedPublicReleaseChecks=Object.freeze(Object.keys(checkTools));
const need=v=>{if(!v)throw Error('Closed managed public release tool input required');};
const closed=(v,keys)=>need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(','));
const sha=v=>need(typeof v==='string'&&/^[a-f0-9]{64}$/.test(v));
const integer=(v,max)=>need(Number.isSafeInteger(v)&&v>0&&v<=max);
function parseManagedPublicReleaseToolsInput(value){
 const windows=Object.hasOwn(value??{},'expectedGuest'),observing=Object.hasOwn(value??{},'observe');closed(value,[...schema.required,...(windows?['expectedGuest']:[]),...(observing?['observe']:[])]);
 need(['desktop-app','host-app'].includes(value.package)&&['canary','stable'].includes(value.channel)&&typeof value.source==='string'&&/^[a-f0-9]{40}$/.test(value.source)&&typeof value.version==='string'&&/^\d+\.\d+\.\d+$/.test(value.version)&&typeof value.deviceId==='string'&&/^[a-f0-9]{16}$/.test(value.deviceId));sha(value.receiptSha256);sha(value.fingerprint);
 if(windows){closed(value.expectedGuest,schema.$defs.expectedGuest.required);need(typeof value.expectedGuest.sid==='string'&&new RegExp(schema.$defs.expectedGuest.properties.sid.pattern).test(value.expectedGuest.sid)&&typeof value.expectedGuest.hardwareId==='string'&&new RegExp(schema.$defs.expectedGuest.properties.hardwareId.pattern).test(value.expectedGuest.hardwareId));}
 if(observing){need(windows);closed(value.observe,schema.$defs.observation.required);need(typeof value.observe.generationId==='string'&&value.observe.generationId.length>0&&value.observe.generationId.length<=256&&typeof value.observe.attemptId==='string'&&new RegExp(schema.$defs.observation.properties.attemptId.pattern).test(value.observe.attemptId));sha(value.observe.proofSha256);}
 const b=value.publicBuild,definition=value.package==='desktop-app'?'desktopBuild':windows?'windowsHostBuild':'macHostBuild';closed(b,schema.$defs[definition].required);need(typeof b.zipName==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,379}\.zip$/.test(b.zipName));integer(b.zipBytes,8589934592);sha(b.zipSha256);
 if(value.package==='desktop-app'){sha(b.buildInfoSha256);sha(b.buildFingerprint);}
 else{need(b.sourceCommit===value.source&&b.version===value.version&&b.kind===(windows?'aglit-public-windows-host-build-v1':'aglit-public-mac-host-build-v1'));if(windows){closed(b.hostFiles,schema.$defs.windowsHostFiles.required);for(const hash of Object.values(b.hostFiles))sha(hash);}else{need(['ai.aglit.desktop','ai.aglit.customer-host'].includes(b.bundleId)&&Array.isArray(b.files)&&b.files.length===5);const expected=['Contents/MacOS/Aglit AI','Contents/Resources/app.asar','Contents/Resources/customer-host-entry.json','Contents/Info.plist','Contents/_CodeSignature/CodeResources'];for(let i=0;i<expected.length;i++){const row=b.files[i];closed(row,schema.$defs.file.required);need(row.path===expected[i]);integer(row.bytes,1073741824);sha(row.sha256);}}}
 const clone=JSON.parse(JSON.stringify(value)),seal=v=>{if(v&&typeof v==='object'){for(const child of Object.values(v))seal(child);Object.freeze(v);}return v;};return seal(clone);
}
function completeManagedPublicReleaseToolsProof(value,platform){
 const suite=platform==='darwin'?managedMacSuite:platform==='win32'?managedWindowsSuite:undefined,validHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
 if(!suite||value?.kind!=='aglit-public-release-tools-v2'||value.suite!==suite||value.state!=='completed'||value.sessionExecution!=='not-dispatched'||value.taskCompletion?.state!=='completed'||value.cleanup?.state!=='completed'||!Array.isArray(value.executions)||!value.checks||JSON.stringify(Object.keys(value.checks).sort())!==JSON.stringify([...managedPublicReleaseChecks].sort()))return false;
 if(new Set(managedPublicReleaseChecks.map(name=>value.checks[name]?.executionId)).size!==managedPublicReleaseChecks.length)return false;
 if(!validHash(value.computerInventorySha256)||value.checks['computer-inventory'].inventorySha256!==value.computerInventorySha256)return false;
 const execution=(id,tool,action,hash)=>validHash(hash)&&value.executions.some(v=>v.id===id&&v.tool===tool&&v.action===action&&v.state==='completed'&&v.proofSha256===hash);
 if(!execution(value.taskCompletion.executionId,'p1_task','update',value.taskCompletion.proofSha256)||!execution(value.taskCompletion.readbackExecutionId,'p1_task','get',value.taskCompletion.readbackProofSha256))return false;
 if(!managedPublicReleaseChecks.every(name=>{const check=value.checks[name];return execution(check?.executionId,...checkTools[name],check?.proofSha256);}))return false;
 if(platform==='win32'&&(value.employeeId!=='root-agent'||value.runtime?.nativeProcess?.pid!==value.runtime?.pid||!validHash(value.runtime?.nativeProcess?.birthDigest)||!validHash(value.runtime?.nativeProcess?.executableSha256)))return false;
 return true;
}
/** Only fixed authored source plus a closed public selector is serialized.
 * Use Node stdin (`node -`) on Windows; do not exceed its command-line limit. */
function managedPublicReleaseToolsProgram(value){const input=parseManagedPublicReleaseToolsInput(value);return '('+FIXED_SOURCE+')('+JSON.stringify(input)+').then(value=>process.stdout.write(JSON.stringify(value))).catch(()=>{process.stderr.write("Original managed release verification failed or is unresolved; inspect the retained intent and actual tool records");process.exitCode=1;})';}
function verifyManagedPublicReleaseTools(value){const input=parseManagedPublicReleaseToolsInput(value);return Function('require','return ('+FIXED_SOURCE+');')(require)(input);}
module.exports={managedMacSuite,managedWindowsSuite,managedPublicReleaseChecks,parseManagedPublicReleaseToolsInput,completeManagedPublicReleaseToolsProof,managedPublicReleaseToolsProgram,verifyManagedPublicReleaseTools};
