const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),esbuild=require('esbuild');
const mod={exports:{}};let entries=[],queued=[],sequence=0;
const code=esbuild.transformSync(fs.readFileSync(path.join(__dirname,'pending-todo-follow-up.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
vm.runInNewContext(code,{module:mod,exports:mod.exports,require:n=>n.includes('session-timeline-log')?{readRecentSessionTimelineEntries:()=>entries,appendSessionTimelineEntry:(_,e)=>entries.push({...e,sequence:++sequence})}:n==='./message-sender-context'?{withMessageSenderContext:x=>x}:require(n)});
const {queuePendingTodoFollowUp,canQueuePendingTodoFollowUp}=mod.exports;
test('unfinished todos continue beyond three successful turns without requiring a todo to close',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-todo-test-'));
 try{entries=[{role:'user',sequence:1,metadata:{}}];sequence=1;queued=[];
  fs.writeFileSync(path.join(dir,'todo-list.json'),JSON.stringify({items:[{id:'original',type:'todo',status:'in_progress'}]}));
  const options={employeeId:'owner',sessionId:'chat',sessionPath:dir,mailbox:{hasPending:()=>false,queue:(_,m,o)=>queued.push(o.idempotencyKey)},emit:()=>{}};
  for(let i=0;i<6;i++)assert.equal(queuePendingTodoFollowUp(options),true);
  assert.equal(new Set(queued).size,6);
  fs.writeFileSync(path.join(dir,'todo-list.json'),JSON.stringify({items:[{id:'original',type:'todo',status:'completed'}]}));
  assert.equal(queuePendingTodoFollowUp(options),false);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('input, approvals, stops and owner boundaries prevent continuation',()=>{
 const ready={userStopped:false,released:false,paused:false,awaitingInput:false,pendingApproval:false,pendingTool:false,subInvocation:false};
 assert.equal(canQueuePendingTodoFollowUp(ready),true);
 for(const key of Object.keys(ready))assert.equal(canQueuePendingTodoFollowUp({...ready,[key]:true}),false,key);
});
