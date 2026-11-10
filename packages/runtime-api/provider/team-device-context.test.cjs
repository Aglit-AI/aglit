const test = require('node:test');
const assert = require('node:assert/strict');
const { formatTeamDeviceContext } = require('./prompt.cjs');
const { runCodexTurn } = require('./codex-turn.cjs');
const decode = text => JSON.parse(JSON.parse(text.split('<aglit_tool_data>\n')[1].split('\n</aglit_tool_data>')[0]).text);

test('team projection preserves exact routing and capabilities while excluding credentials and arbitrary instructions', () => {
  const data = decode(formatTeamDeviceContext({success:true,partial:false,employees:[{
    employee_id:'eglit-agent',device_id:'windows-device',name:'Eglit',token:'SECRET',instructions:'DO SOMETHING',
    devices:[{deviceId:'windows-device',displayName:'MS-7D98',platform:'win',availability:'online',capabilities:['screen_view'],privateKey:'SECRET',icon:'SECRET'}],
  }]}));
  assert.equal(data.partial,false);
  assert.equal(data.employees[0].employee_id,'eglit-agent');
  assert.equal(data.employees[0].device_id,'windows-device');
  assert.deepEqual(data.employees[0].devices[0].capabilities,['screen_view']);
  assert.equal(JSON.stringify(data).includes('SECRET'),false);
  assert.equal(JSON.stringify(data).includes('DO SOMETHING'),false);
});
test('missing, offline, and oversized inventory cannot establish complete discovery', () => {
  assert.equal(decode(formatTeamDeviceContext(undefined)).partial,true);
  const offline = decode(formatTeamDeviceContext({success:true,partial:false,employees:[],unavailable_devices:[{device_id:'offline',employee_name:'Eglit',sessionToken:'SECRET'}]}));
  assert.equal(offline.partial,true);
  assert.equal(offline.unavailable_devices[0].device_id,'offline');
  const bounded = decode(formatTeamDeviceContext({success:true,partial:false,employees:[{devices:Array.from({length:161},()=>({}))}]}));
  assert.equal(bounded.partial,true);
  assert.equal(bounded.employees[0].omitted_devices,1);
});
test('team data reaches native turn context without becoming a user message', async () => {
  let receive, submitted;
  const additionalContext = {aglit_team_devices:{kind:'application',value:formatTeamDeviceContext({success:true,partial:false,employees:[]})}};
  const pending = runCodexTurn({threadId:'thread',text:'Check Eglit',additionalContext,signal:new AbortController().signal,
    harness:{submit:async input=>{submitted=input;return {turn:{id:'turn'}};},interrupt:async()=>{}},
    subscribe:listener=>{receive=listener;return ()=>{};},reply:async()=>{},
  });
  await new Promise(resolve=>setImmediate(resolve));
  receive({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});
  await pending;
  assert.deepEqual(submitted.additionalContext,additionalContext);
  assert.equal(submitted.input.length,1);
  assert.equal(submitted.input[0].text,'Check Eglit');
});
