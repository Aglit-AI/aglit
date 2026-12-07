// Run: node --import tsx --test packages/desktop-app/api/src/services/core/chat-resource-registry.test.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {ChatResourceRegistry} = require('./chat-resource-registry.ts');
const owner = {employeeId:'employee',sessionId:'original-chat',taskId:'task',ticketId:'EFTO-472'};
function fixture(run) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'chat-resource-registry-'));
  try {run(new ChatResourceRegistry(()=>directory),directory);}
  finally {fs.rmSync(directory,{recursive:true,force:true});}
}
test('ownership survives restart and cannot be replaced or removed by another chat',()=>fixture((registry,directory)=>{
  registry.register('terminal','original-terminal',owner,1234);
  const reopened=new ChatResourceRegistry(()=>directory);
  assert.equal(reopened.list()[0].openedAt,1234);
  for(const intruder of [{...owner,employeeId:'other'},{...owner,sessionId:'other'}]) {
    for(const action of ['register','annotate','touch','unregister','observe'])
      assert.throws(()=>reopened[action]('terminal','original-terminal',intruder),/another employee or chat/);
  }
  reopened.register('terminal','original-terminal',owner);
  assert.equal(reopened.list()[0].openedAt,1234);
  reopened.unregister('terminal','original-terminal',owner);
  assert.deepEqual(new ChatResourceRegistry(()=>directory).list(),[]);
}));
test('persists only attribution and samples rapid activity without repeated writes',()=>fixture((registry,directory)=>{
  const invocation={...owner,prompt:'PRIVATE_CONTENT',connection:{token:'PRIVATE_TOKEN'}};
  invocation.circular=invocation;
  registry.register('automation-session','worker',invocation);
  const file=path.join(directory,fs.readdirSync(directory)[0]);
  const before=fs.readFileSync(file,'utf8');
  assert.equal(before.includes('PRIVATE_'),false);
  assert.deepEqual(Object.keys(JSON.parse(before)).sort(),['employeeId','kind','lastUsedAt','openedAt','resourceId','sessionId','taskId','ticketId','version'].sort());
  const stat=fs.statSync(file);
  for(let i=0;i<100;i++)registry.observe('automation-session','worker',owner);
  assert.equal(fs.statSync(file).mtimeMs,stat.mtimeMs);
  registry.unregister('automation-session','worker',owner);
  registry.annotate('automation-session','worker',{...owner,ticketId:'late-lookup'});
  assert.deepEqual(registry.list(),[]);
}));
test('resource kinds remain separate and malformed records never authorize removal',()=>fixture((registry,directory)=>{
  registry.register('terminal','same-id',owner);
  registry.register('provider-process','same-id',owner);
  assert.equal(registry.list().length,2);
  const file=path.join(directory,fs.readdirSync(directory)[0]);
  fs.writeFileSync(file,'corrupt');
  assert.throws(()=>registry.list());
  assert.equal(fs.readFileSync(file,'utf8'),'corrupt');
}));
