const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),esbuild=require('esbuild');
const mod={exports:{}};let entries=[],queued=[],sequence=0;
const code=esbuild.transformSync(fs.readFileSync(path.join(__dirname,'pending-todo-follow-up.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
vm.runInNewContext(code,{module:mod,exports:mod.exports,require:n=>n.includes('session-timeline-log')?{readLatestSessionUserSequence:()=>sequence,appendSessionTimelineEntry:(_,e)=>entries.push({...e,sequence:++sequence})}:require(n)});
const {queuePendingTodoFollowUp,canQueuePendingTodoFollowUp}=mod.exports;
test('todo hint is ordinary native input with display-only automation metadata',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-todo-test-'));
 try{entries=[{role:'user',sequence:1,metadata:{}}];sequence=1;queued=[];
  fs.writeFileSync(path.join(dir,'todo-list.json'),JSON.stringify({items:[{id:'original',type:'todo',status:'in_progress'}]}));
  const calls=[];
  const options={employeeId:'owner',sessionId:'chat',sessionPath:dir,
   mailbox:{hasPending:()=>false,queue:(_,message,metadata)=>queued.push({message,...metadata})},
   dispatcher:{prepare:async intent=>(calls.push('prepare'),{intent}),ready:async()=>calls.push('ready'),dispatch:async()=>calls.push('dispatch'),forget:async()=>calls.push('forget')},
   canContinue:async()=>true,emit:()=>{}};
  assert.equal(await queuePendingTodoFollowUp(options),true);
  assert.match(queued[0].message,/^Hint: Your turn ended with these todos still open:\n- \[in_progress\] original\n/);
  assert.doesNotMatch(queued[0].message,/Message context|kind.*agent/);
  assert.equal(queued[0].source,'pending_todo_automation');
  assert.equal(entries.at(-1).role,'user');
  assert.equal(entries.at(-1).metadata.author,undefined);
  assert.equal(entries.at(-1).metadata.clientMessageId,queued[0].idempotencyKey);
  assert.deepEqual(calls,['prepare','ready','dispatch']);
  // New native turns remain available while work is outstanding, just like user input.
  assert.equal(await queuePendingTodoFollowUp(options),true);
  assert.notEqual(queued[0].idempotencyKey,queued[1].idempotencyKey);
  const before=queued.length;
  assert.equal(await queuePendingTodoFollowUp({...options,canContinue:async()=>false}),false);
  assert.equal(await queuePendingTodoFollowUp({...options,mailbox:{...options.mailbox,hasPending:()=>true}}),false);
  assert.equal(queued.length,before);
  fs.writeFileSync(path.join(dir,'todo-list.json'),JSON.stringify({items:[{id:'original',type:'todo',status:'completed'}]}));
  assert.equal(await queuePendingTodoFollowUp(options),false);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('input, approvals, stops and owner boundaries prevent continuation',()=>{
 const ready={userStopped:false,released:false,paused:false,awaitingInput:false,pendingApproval:false,pendingTool:false,subInvocation:false};
 assert.equal(canQueuePendingTodoFollowUp(ready),true);
 for(const key of Object.keys(ready))assert.equal(canQueuePendingTodoFollowUp({...ready,[key]:true}),false,key);
});
