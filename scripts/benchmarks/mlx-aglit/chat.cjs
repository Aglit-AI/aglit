/** Authenticated SDK client for one actual Aglit source-harness benchmark session. */
const fs=require('node:fs');const path=require('node:path');
const args=process.argv.slice(2);const option=name=>{const i=args.indexOf(name);return i<0?null:args[i+1]};
const profile=option('--profile'),repo=option('--repository'),output=option('--output'),message=option('--message-file');
if(!profile||!repo||!output)throw Error('profile, repository and output are required');
process.env.AGLIT_USER_DATA_PATH=profile;
const sdk=require(path.join(repo,'packages/sdk'));fs.mkdirSync(output,{recursive:true});
(async()=>{
 const sessionFile=path.join(output,'session.json');let session;
 if(fs.existsSync(sessionFile))session=JSON.parse(fs.readFileSync(sessionFile,'utf8'));
 else{
  const agents=await sdk.callLocalSdk({method:'GET',path:'/agents'},{timeoutMs:15000});
  const agent=agents.agents?.find(value=>value.id==='root-agent');if(!agent)throw Error('Canonical source agent unavailable');
  session=await sdk.callLocalSdk({method:'POST',path:'/chats/init',body:{agentId:agent.id,provider:'codex',model:'mlx-community/Qwen3.5-9B-4bit',focus:false}},{timeoutMs:30000});
  if(!session.success||!session.sessionId)throw Error('Session initialization failed');
  fs.writeFileSync(sessionFile,JSON.stringify(session,null,2));
 }
 if(message){
  const accepted=await sdk.callLocalSdk({method:'POST',path:'/chats/send',body:{agentId:session.agentId,sessionId:session.sessionId,query:fs.readFileSync(message,'utf8'),model:'mlx-community/Qwen3.5-9B-4bit',provider:'codex',focus:false}},{timeoutMs:30000});
  console.log('Message accepted',accepted.success,'in actual Aglit session',session.sessionId);
 }
 const result=await sdk.callLocalSdk({method:'GET',path:`/chats/${encodeURIComponent(session.sessionId)}?agentId=${encodeURIComponent(session.agentId)}&includeFullToolData=false&messageLimit=8&toolExecutionLimit=8`},{timeoutMs:15000});
 const chat=result.conversation||result;
 const snapshot={sessionId:session.sessionId,model:'mlx-community/Qwen3.5-9B-4bit',status:chat.status,messages:chat.messages,toolExecutions:chat.toolExecutions};
 fs.writeFileSync(path.join(output,'chat-snapshot.json'),JSON.stringify(snapshot,null,2));
 console.log('Snapshot saved',{keys:Object.keys(chat),messages:chat.messages?.length,tools:chat.toolExecutions?.length});
})().catch(error=>{console.error(error.name,error.message);process.exitCode=1});
