'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const req = Module.createRequire(root + '/package.json');
const ts = req('typescript');
const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = publicKey.export({type:'spki',format:'pem'});
const fingerprint = crypto.createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex');
function load(name, mocks, cache = new Map()) {
 const file = path.resolve(root, 'src/worker', name);
 if(cache.has(file)) return cache.get(file).exports;
 const mod = new Module(file,module); mod.filename=file; mod.paths=req.resolve.paths('hono'); cache.set(file,mod);
 mod.require = id => {
  if(id in mocks) return mocks[id];
  if(id.startsWith('.')) return load(path.relative(root+'/src/worker',path.resolve(path.dirname(file),id+'.ts')),mocks,cache);
  return req(id);
 };
 const source = fs.readFileSync(file, 'utf8');
 mod._compile(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
 return mod.exports;
}
function fixture({signed=true,enabled=true,owner='owner',recipient='owner@example.test',deviceId='computer',payloadDevice='computer', attentionStoreAvailable=true}={}) {
 const values=new Map(), attentionEvents=new Map();
 const kv={get:async(k,opts)=>{const v=values.get(k);return v===undefined?null:((opts==='json'||opts?.type==='json')?JSON.parse(v):v);},put:async(k,v)=>values.set(k,v),delete:async k=>values.delete(k),list:async()=>({keys:[],list_complete:true})};
 values.set('workspace-device:global:device:computer',JSON.stringify({deviceId:'computer',enabled,ownerUserId:'owner',ownerEmail:'owner@example.test',publicKey:pem,publicKeyFingerprint:fingerprint}));
 values.set('users:owner',JSON.stringify(['phone']));
 values.set('device:owner:phone',JSON.stringify({deviceId:'phone',userEmail:'owner@example.test',platform:'android',service:'fcm',status:'active',pushToken:'synthetic-test-token',deviceLabel:'Test phone'}));
 const mocks={
 './enrolled-team':{enrolledTeamForDevice:async()=>undefined},
 './team-access-catalog':{teamsForDevice:async()=>[]},
 './team-access-state':{requestTeamPolicy:async()=>({authorized:false})},
 './notification-event-state':{
  NOTIFICATION_AUDIT_FALLBACK_PREFIX:'audit:',
  notificationEventStub:env=>env.ATTENTION_TEST && attentionStoreAvailable ? {
   fetch:async(url, options)=>{
    assert.equal(new URL(url).pathname,'/attention');
    const record=JSON.parse(options.body);
    if(!attentionEvents.has(record.id)) attentionEvents.set(record.id,record);
    return new Response(null,{status:204});
   },
  } : null,
 },
 };
 const policy=load('team-notification-recipient-policy.ts',mocks);
 let sends=0;
 const deps={requireAuth:async(c,next)=>{c.set('authenticatedUser',{id:owner,email:'owner@example.test'});if(signed)c.set('managedDeviceAuth',{ok:true,deviceId,ownerUserId:owner});await next();},
 resolveAuthorizedNotificationRecipients:async(env,user,emails,source)=>{
  const result=[];for(const email of emails.length?emails:[user.email]){
   if(source?await policy.acceptedTeamNotificationRecipient(env,source,email):email===user.email)result.push({userId:user.id,email});
  }return result;
 },resolveFcmServiceAccount:()=>({}),resolveWebPushPublicKey:()=>null,sendFcmNotification:async()=>{sends++;return{success:true};},
 pushDevicePrefix:'device:',pushUserDevicesPrefix:'users:',pushTokenToDevicePrefix:'tokens:',pushLatestNotificationPrefix:'latest:'};
 const app=load('push-notification-management-worker.ts',mocks).createPushNotificationManagementWorker(deps);
 const now=Date.now();
 const payload={type:'todo_completed',title:'Aglit AI',body:'Open Aglit to view this notification.',actionable:false,data:{employeeId:'local-agent',deviceId:payloadDevice,sessionId:'chat',deepLink:'aglit-ai://chats?employeeId=local-agent&sessionId=chat&deviceId='+encodeURIComponent(payloadDevice),encryptedPayload:{senderPublicKey:'A'.repeat(124),envelope:{_aglitEncrypted:true,algorithm:'AES-256-GCM',nonce:'A'.repeat(16),ciphertext:'A'.repeat(32)},authentication:{version:1,sourceDeviceId:deviceId,recipientAccountHash:'a'.repeat(64),recipientKeyFingerprint:'b'.repeat(64),createdAt:now,expiresAt:now+60000,messageId:crypto.randomUUID(),signature:'A'.repeat(344)}}}};
 return {send:async(type='todo_completed')=>{payload.type=type;const response=await app.request('https://staging.example.test/me/push/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({recipientEmails:[recipient],perDevicePayloads:[{deviceId:'phone',payload}]})},{SCOPED_REMOTE_DEVICES:kv,PUSH_DEVICES:kv});return{status:response.status,body:await response.json()};},attention:async(overrides={},extra={})=>{
 const attention={employeeId:'local-agent',sessionId:'chat',deviceId:'computer',
  eventId:'start:chat:turn',createdAt:new Date().toISOString(),attentionKind:'open_window',...overrides};
 const response=await app.request('https://staging.example.test/me/push/attention',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({recipientEmails:[recipient],attention,...extra}),
 },{SCOPED_REMOTE_DEVICES:kv,PUSH_DEVICES:kv,ATTENTION_TEST:true});
 return {status:response.status,body:await response.json()};
},records:()=>[...attentionEvents.values()],fallbackWrites:()=>[...values.keys()].filter(key=>key.startsWith('push-notification-audit:')).length,sends:()=>sends};
}

test('signed owner publishes account-wide activity without OS delivery',async()=>{
 const f=fixture(),createdAt=new Date(Date.now()-1000).toISOString();
 const r=await f.attention({createdAt});assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(f.sends(),0);
 const records=f.records();assert.equal(records.length,1);
 assert.equal(records[0].createdAt,createdAt);
 assert.equal(records[0].attention.eventId,'start:chat:turn');
 assert.equal(records[0].attention.deviceId,'computer');
 assert.equal(records[0].body,'Chat activity');
 await f.attention({createdAt});assert.equal(f.records().length,1);
 assert.equal(f.fallbackWrites(),0);
});
test('unavailable event stream makes attention retryable without a KV write or OS push',async()=>{
 const f=fixture({attentionStoreAvailable:false}),r=await f.attention();
 assert.equal(r.status,503);
 assert.equal(f.fallbackWrites(),0);
 assert.equal(f.sends(),0);
});
for(const [label,opts] of [['unsigned',{signed:false}],['disabled',{enabled:false}],
 ['wrong owner',{owner:'foreign'}],['unknown device',{deviceId:'foreign'}],
 ['foreign recipient',{recipient:'foreign@example.test'}]]) test(label+' cannot publish account attention',async()=>{
 const f=fixture(opts),r=await f.attention();assert.equal(r.status,403,JSON.stringify(r));assert.equal(f.sends(),0);
});
for(const overrides of [{deviceId:'foreign'},{sessionId:''},{eventId:''},
 {createdAt:'invalid'},{createdAt:'2020-01-01T00:00:00Z'},{attentionKind:'arbitrary'},
 {body:'private conversation text'}]) test('rejects malformed or private activity '+JSON.stringify(overrides),async()=>{
 const f=fixture(),r=await f.attention(overrides);assert.equal(r.status,400,JSON.stringify(r));assert.equal(f.sends(),0);
});

for(const type of ['todo_completed','session_completed']) test('owner receives '+type+' from a signed personal computer without a team',async()=>{
 const f=fixture(),r=await f.send(type);assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(f.sends(),1);assert.equal(r.body.results[0].success,true);
});
for(const [label,opts] of [['unsigned',{signed:false}],['disabled',{enabled:false}],['wrong owner',{owner:'foreign'}],['unknown device',{deviceId:'foreign'}],['foreign recipient',{recipient:'foreign@example.test'}],['wrong payload device',{payloadDevice:'foreign'}]]) test(label+' cannot deliver',async()=>{
 const f=fixture(opts),r=await f.send();assert.ok(r.status===400||r.status===403,JSON.stringify(r));assert.equal(f.sends(),0);
});
