const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');
const source = path.join(__dirname, 'open-windowed-chats.ts');
const taskTarget = path.resolve(__dirname, '../../../../task/task-chat-target.ts');
function load(file, requireModule) {
  const module = {exports:{}};
  const code = esbuild.transformSync(fs.readFileSync(file, 'utf8'), {
    loader:'ts',format:'cjs',supported:{'dynamic-import':false},
  }).code;
  vm.runInNewContext(code, {module,exports:module.exports,require:requireModule,Set,Date,console});
  return module.exports;
}
const targets = load(taskTarget, () => {throw Error('Unexpected dependency');});
class Storage {}
class Settings {}
class Notifications {}
function fixture(tasks, targetAudience = ['owner@example.invalid'], failPersistence = false) {
  const events = [], reads = [], journal = [];
  const storage = {};
  const notifications = {publishInAppAttention: async (payload, recipientEmails) => {
    if (failPersistence) throw new Error('Journal unavailable');
    const data = {...payload.data, notificationType:payload.type};
    journal.push({data, recipientEmails});
    events.push([data.sessionId,data.employeeId,{type:'chat_attention',data}]);
    return data;
  }};
  const module = load(source, name => {
    if (name === 'node:crypto') return require(name);
    if (name === 'tsyringe') return {container:{resolve:type => type === Storage ? storage : type === Notifications ? notifications : {getSetting:async()=> 'device-original'}}};
    if (name.endsWith('/file-storage-manager')) return {FileStorageManager:Storage};
    if (name.endsWith('/system-settings-service')) return {SystemSettingsService:Settings};
    if (name.endsWith('/push-notification-service')) return {PushNotificationService:Notifications,resolveNotificationRemoteDeviceId:()=> 'device-original'};
    if (name.endsWith('/notification-session-scope')) return {
      resolveLocalAttentionOwner:async()=> 'owner@example.invalid',
      resolveNotificationSessionScope:(_storage,_employee,session)=> ({allowedNotificationRecipientEmails:session === 'caller-chat' ? ['owner@example.invalid'] : targetAudience}),
    };
    if (name.endsWith('/task-execution-service')) return {getConfiguredTaskEmployeeId:task=> task.sequence?.tool?.config?.employeeId};
    if (name.endsWith('/task-chat-target')) return targets;
    if (name.endsWith('/chat-orchestrator-service')) return {broadcastSessionEventGlobally:(...args)=> events.push(args)};
    throw Error('Unexpected dependency: ' + name);
  });
  const taskTool = {execute:async args=> {
    reads.push(args);
    return tasks[args.taskId] ? {_meta:{result:{task:tasks[args.taskId]}}} : {isError:true};
  }};
  return {events, reads, journal, run:args=> module.openWindowedChats(args,{employeeId:'caller',sessionId:'caller-chat'},taskTool)};
}
const task = {id:'task-1',name:'Existing work',chatSessionId:'existing-chat',sequence:{tool:{config:{employeeId:'employee-1'}}}};
test('navigation uses canonical existing task chat and emits once for duplicates',async()=>{
  const f = fixture({'task-1':task,'task-2':{...task,id:'task-2'}});
  const result = await f.run({task_ids:['task-1','task-1','task-2'],workspace_id:'caller-forged-selector'});
  assert.equal(result.isError,false);
  assert.equal(f.events.length,1);
  assert.equal(f.journal.length,1);
  assert.deepEqual(f.journal[0].recipientEmails,['owner@example.invalid']);
  assert.equal(f.journal[0].data.eventId,JSON.parse(result.content[0].text).results[0].event_id);
  assert.equal(f.journal[0].data.attentionKind,'open_window');
  assert.deepEqual(f.reads.map(args=> Object.keys(args).sort()),[['action','taskId'],['action','taskId']]);
  const event = f.events[0][2];
  assert.equal(event.data.employeeId,'employee-1');
  assert.equal(event.data.sessionId,'existing-chat');
  assert.equal(event.data.deviceId,'device-original');
  assert.equal('workspaceId' in event.data,false);
  assert.equal(JSON.parse(result.content[0].text).results[1].status,'duplicate');
});
test('wrong device, audience, inaccessible task and missing chat emit no navigation',async()=>{
  const cases = [
    [fixture({'task-1':{...task,delegatedExecution:{sessionId:'other-chat',employeeId:'other',employeeDeviceId:'other-device'}}}), 'no_chat'],
    [fixture({'task-1':task},['different@example.invalid']), 'no_chat'],
    [fixture({}), 'unavailable'],
    [fixture({'task-1':{...task,chatSessionId:undefined}}), 'no_chat'],
  ];
  for(const [f,status] of cases){
    const result = await f.run({task_ids:['task-1']});
    assert.equal(result.isError,true);
    assert.equal(JSON.parse(result.content[0].text).results[0].status,status);
    assert.equal(f.events.length,0);
  }
});

test('journal failure never reports a successful open request',async()=>{
  const f = fixture({'task-1':task},['owner@example.invalid'],true);
  await assert.rejects(f.run({task_ids:['task-1']}), /Journal unavailable/);
  assert.equal(f.events.length,0);
});
