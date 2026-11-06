/** Authenticated SDK client for one actual Aglit source-harness benchmark session. */
const fs=require('node:fs');const path=require('node:path');
const args=process.argv.slice(2);const option=name=>{const i=args.indexOf(name);return i<0?null:args[i+1]};
const profile=option('--profile'),repo=option('--repository'),output=option('--output'),message=option('--message-file');
const employeeId=option('--agent')||'root-agent';
if(!profile||!repo||!output)throw Error('profile, repository and output are required');
const privateProfile=path.resolve(profile),stat=fs.lstatSync(privateProfile);
const sourceReceipt=require(path.join(repo,'packages/desktop-app/shared/computer-use-development.cjs')).readComputerUseDevelopment();
if((!path.basename(privateProfile).includes('(Dev)')&&sourceReceipt?.profile!==privateProfile)||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)||fs.realpathSync(privateProfile)!==privateProfile)throw Error('A private owned Dev profile is required');
process.env.AGLIT_USER_DATA_PATH=privateProfile;process.env.AGLIT_SDK_TRANSPORT='http';
const configPath=path.join(privateProfile,'ipc/sdk-ipc.json');
const sdk=require(path.join(repo,'packages/sdk'));fs.mkdirSync(output,{recursive:true});
function nativeOutcome(session){
 if(![session.employeeId,session.sessionId].every(value=>/^[a-zA-Z0-9_-]{1,160}$/.test(value)))throw Error('Invalid native session identity');
 const root=path.join(privateProfile,'agents',session.employeeId,'sessions',session.sessionId,'.codex-home','.codex','sessions');
 const events=[];let bytes=0,entries=0,files=0,partialTail=false;
 function visit(directory,depth=0){
  if(depth>4)throw Error('Native history depth exceeds observation budget');
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
   if(++entries>128)throw Error('Native history inventory exceeds observation budget');
   const filename=path.join(directory,entry.name);
   if(entry.isSymbolicLink())throw Error('Native history symlink refused');
   if(entry.isDirectory()){visit(filename,depth+1);continue;}
   if(!entry.isFile()||!entry.name.endsWith('.jsonl'))continue;
   if(++files>16||(bytes+=fs.statSync(filename).size)>64*1024*1024)throw Error('Native history exceeds observation budget');
   const lines=fs.readFileSync(filename,'utf8').split('\n');
   for(let index=0;index<lines.length;index++){
    if(!lines[index].trim())continue;
    let row;try{row=JSON.parse(lines[index]);}catch(error){if(index===lines.length-1){partialTail=true;continue;}throw error;}
    const payload=row.payload||{};
    if(row.type==='event_msg'&&['task_started','task_complete','turn_aborted'].includes(payload.type))events.push({timestamp:row.timestamp,...payload});
    if(row.type==='response_item'&&payload.role==='assistant'){
     const text=(payload.content||[]).filter(part=>part.type==='output_text').map(part=>part.text).join('\n');
     if(text)events.push({timestamp:row.timestamp,type:'assistant_output',text});
    }
   }
  }
 }
 if(!fs.existsSync(root))return {files:0,completed:false,events:[]};
 if(fs.realpathSync(root)!==root)throw Error('Canonical native history required');
 visit(root);events.sort((a,b)=>String(a.timestamp).localeCompare(String(b.timestamp)));
 const terminal=events.filter(event=>event.type!=='assistant_output').at(-1);
 return {files,partialTail,completed:files===1&&!partialTail&&terminal?.type==='task_complete',events};
}
(async()=>{
 const sessionFile=path.join(output,'session.json');let session;
 if(fs.existsSync(sessionFile))session=JSON.parse(fs.readFileSync(sessionFile,'utf8'));
 else{
  const agents=await sdk.callLocalSdk({method:'GET',path:'/agents'},{configPath,timeoutMs:15000});
  const agent=agents.agents?.find(value=>value.id===employeeId);if(!agent)throw Error('Requested source agent unavailable');
  const selection=args.includes('--profile-default-model')?{}:{provider:'custom',model:'mlx-community/Qwen3.5-9B-4bit'};
  session=await sdk.callLocalSdk({method:'POST',path:'/chats/init',body:{employeeId:agent.id,...selection,focus:false}},{configPath,timeoutMs:30000});
  if(!session.success||!session.sessionId)throw Error('Session initialization failed');
  fs.writeFileSync(sessionFile,JSON.stringify(session,null,2));
 }
 if(session.employeeId!==employeeId||session.provider!=='custom'||session.model!=='mlx-community/Qwen3.5-9B-4bit')throw Error('Session did not select the requested agent and admitted local model; no message was sent');
 const catalog=await sdk.callLocalSdk({method:'GET',path:`/agents/${encodeURIComponent(session.employeeId)}/model-catalog`},{configPath,timeoutMs:15000});
 if(!catalog.catalog?.models?.some(model=>model.id===session.model&&model.provider==='custom'))throw Error('Local model is not in the admitted source catalog; no message was sent');
 if(message){
  const accepted=await sdk.callLocalSdk({method:'POST',path:'/chats/stream',body:{employeeId:session.employeeId,sessionId:session.sessionId,query:fs.readFileSync(message,'utf8')}},{configPath,timeoutMs:30000});
  console.log('Message accepted',accepted.success,'in actual Aglit session',session.sessionId);
 }
 const result=await sdk.callLocalSdk({method:'GET',path:`/chats/${encodeURIComponent(session.sessionId)}?employeeId=${encodeURIComponent(session.employeeId)}&includeFullToolData=false&messageLimit=8&toolExecutionLimit=8`},{configPath,timeoutMs:15000});
 const chat=result.conversation||result;
 const native=nativeOutcome(session);
 const snapshot={sessionId:session.sessionId,engine:session.provider,model:session.model,status:chat.status,messages:chat.messages,toolExecutions:chat.toolExecutions,native};
 fs.writeFileSync(path.join(output,'chat-snapshot.json'),JSON.stringify(snapshot,null,2));
 console.log('Snapshot saved',{messages:chat.messages?.length,tools:chat.toolExecutions?.length,nativeFiles:native.files,nativeCompleted:native.completed});
})().catch(error=>{console.error(error.name,error.message);process.exitCode=1});
