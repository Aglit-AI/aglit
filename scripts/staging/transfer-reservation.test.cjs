'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const {sha}=require('./transfer-custody.cjs');
function load(overrides={}){
 const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'transfer-custody.cjs'),'utf8'),{module,process,require:name=>name==='node:fs'?{...fs,...overrides}:require(name)});return module.exports;
}
function fixture(t,overrides){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'transfer-reservation-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const state=path.join(root,'receiver');fs.mkdirSync(state,{mode:0o700});
 const json=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});};
 json(path.join(state,'host.json'),{hardwareUuid:'ABC-123'});json(path.join(state,'candidate.lock/owner.json'),{sourceSha:'0'.repeat(40),artifactSha256:'1'.repeat(64)});
 const producer={pipelineId:'pipeline-'+'a'.repeat(32),runId:crypto.randomUUID(),attemptId:crypto.randomUUID(),deviceId:crypto.randomUUID(),sourceSha:'2'.repeat(40),configRevision:'3'.repeat(64),script:'deploy',launchSha256:'4'.repeat(64),tokenSha256:sha('private-fixture-token'),supervisorIdentity:{pid:61563,birth:'fixture producer birth'}};
 const binding={version:1,owner:crypto.randomUUID(),receiverHardwareUuid:'ABC-123',sourceSha:producer.sourceSha,artifactSha256:'5'.repeat(64),producer};
 const hash=sha(JSON.stringify(binding)),proof={kind:'staging-native-exit-v1',producer,receiptSha256:'6'.repeat(64),exitCode:1,completedAt:'2026-11-13T16:42:54.504Z'};
 const custody=load(overrides?.(state)).createCustody({hardwareUuid:()=> 'ABC-123',processIdentity:()=>({pid:1234,birth:'fixture receiver birth'})});
 return {root,state,binding,hash,proof,custody};
}
test('binding ENOSPC occurs before shared lock acquisition; intent remains private and complete lock is never published',t=>{
 const f=fixture(t,()=>({openSync(file,...args){if(file.endsWith('/reservation/binding.json'))throw Object.assign(Error('Injected ENOSPC'),{code:'ENOSPC'});return fs.openSync(file,...args);}}));
 assert.throws(()=>f.custody.reserve(f.state,f.binding),e=>e.code==='ENOSPC');assert.ok(!fs.existsSync(path.join(f.state,'transfer.lock')));
 const intent=path.join(f.state,'transfer-intents',f.binding.owner,'intent.json');assert.equal(fs.statSync(intent).mode&0o777,0o600);
 assert.equal(JSON.parse(fs.readFileSync(intent)).bindingSha256,f.hash);
});
test('failed atomic publication preserves uncertain partial reservation and refuses recovery',t=>{
 const f=fixture(t,state=>({renameSync(from,to){if(to===path.join(state,'transfer.lock/reservation'))throw Object.assign(Error('Injected EIO'),{code:'EIO'});return fs.renameSync(from,to);}}));
 assert.throws(()=>f.custody.reserve(f.state,f.binding),e=>e.code==='EIO');
 assert.deepEqual(fs.readdirSync(path.join(f.state,'transfer.lock')),[]);
 assert.ok(fs.existsSync(path.join(f.state,'transfer-intents',f.binding.owner,'reservation/binding.json')));
 assert.throws(()=>f.custody.recover(f.state,f.binding.owner,f.hash,f.proof));assert.ok(fs.existsSync(path.join(f.state,'transfer.lock')));
});
test('positively closed pre-upload cleanup failure is recoverable and cannot admit an installer',t=>{
 const f=fixture(t,state=>({rmSync(file,...args){if(file===path.join(state,'incoming/artifact'))throw Object.assign(Error('Injected cleanup EACCES'),{code:'EACCES'});return fs.rmSync(file,...args);}}));
 fs.mkdirSync(path.join(f.state,'incoming/artifact'),{recursive:true,mode:0o700});
 const candidate=fs.readFileSync(path.join(f.state,'candidate.lock/owner.json'));
 assert.throws(()=>f.custody.reserve(f.state,f.binding),e=>e.code==='EACCES');assert.equal(f.custody.inspect(f.state).bindingSha256,f.hash);
 const members=fs.readdirSync(path.join(f.state,'transfer.lock/reservation')).sort();assert.deepEqual(members,['binding.json','owner','source']);
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.state,'transfer.lock/decision.json'))).phase,'pre-upload-failed');
 assert.throws(()=>f.custody.claim(f.state,f.binding.owner,f.hash,f.binding.sourceSha,f.binding.artifactSha256));
 assert.throws(()=>f.custody.recover(f.state,f.binding.owner,f.hash,{...f.proof,exitCode:0}));
 const first=f.custody.recover(f.state,f.binding.owner,f.hash,f.proof),repeat=f.custody.recover(f.state,f.binding.owner,f.hash,f.proof);
 assert.equal(first.status,'failed-transfer-closed');assert.deepEqual(first,repeat);
 assert.deepEqual(Object.keys(first).sort(),['bindingSha256','owner','receiptSha256','status','version']);
 assert.ok(!JSON.stringify(first).includes('token'));assert.deepEqual(fs.readFileSync(path.join(f.state,'candidate.lock/owner.json')),candidate);
});
test('existing legacy lock is never replaced or attributed by a new prepared intent',t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.state,'transfer.lock'),{mode:0o700});fs.writeFileSync(path.join(f.state,'transfer.lock/owner'),'legacy-owner',{mode:0o600});
 assert.throws(()=>f.custody.reserve(f.state,f.binding),e=>e.code==='EEXIST');assert.equal(fs.readFileSync(path.join(f.state,'transfer.lock/owner'),'utf8'),'legacy-owner');
 assert.ok(!fs.existsSync(path.join(f.state,'transfer.lock/decision.json')));
});
function readiness(fetch,setTimeout){
 const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'install.cjs'),'utf8'),{module,require,__dirname,process,console,fetch,setTimeout,AbortSignal});return module.exports.completeWhenReady;
}
test('healthy revision does not swallow custody completion failure or retry health',async()=>{
 let fetches=0,completions=0,retries=0;const failure=Error('Injected custody completion EIO');
 const check=readiness(async()=>{fetches++;return {ok:true,json:async()=>({sourceSha:'source',artifactSha256:'artifact'})};},()=>{retries++;assert.fail('Custody failure must escape immediately');});
 await assert.rejects(check(58987,'source','artifact',()=>{completions++;throw failure;}),e=>e===failure);
 assert.equal(fetches,1);assert.equal(completions,1);assert.equal(retries,0);
});
test('health transport failure remains retryable and completion runs once after matching revision',async()=>{
 let fetches=0,completions=0,retries=0;
 const check=readiness(async()=>{fetches++;if(fetches===1)throw Error('Transient transport');return {ok:true,json:async()=>({sourceSha:'source',artifactSha256:'artifact'})};},fn=>{retries++;fn();});
 assert.equal(await check(58987,'source','artifact',()=>completions++),true);assert.equal(fetches,2);assert.equal(completions,1);assert.equal(retries,1);
});
