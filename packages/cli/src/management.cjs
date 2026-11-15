'use strict';

const options = {
  'pipelines-promote':['to','run','source','request-id','json'],
  'access-status':['json'], 'access-enable':['json'], 'access-disable':['json'],
  'employees-list':['capacity','json'],
  'soul-get':['employee','json'], 'soul-set':['employee','file','json'],
  'messages-send':['employee','task','message','file','source-session','json'],
  'tasks-list':['employee','search','status','limit','cursor','json'], 'tasks-get':['employee','json'],
};
const id = (value, label) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value)) throw Error('Provide an exact '+label+' ID.');
  return value;
};
function textFile(file, maximum) {
  const fs = require('node:fs');
  if (fs.lstatSync(file).isSymbolicLink()) throw Error('Use a regular UTF-8 text file, not a symbolic link.');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > maximum * 4) throw Error('Use a regular UTF-8 text file of at most '+maximum+' characters.');
    const buffer = Buffer.alloc(maximum * 4 + 1);
    const size = fs.readSync(descriptor, buffer, 0, buffer.length, 0);
    const text = new TextDecoder('utf-8', {fatal:true}).decode(buffer.subarray(0,size));
    if (text.length > maximum) throw Error('Text exceeds '+maximum+' characters.');
    return text;
  } finally { fs.closeSync(descriptor); }
}
function validate(command, argument, values) {
  if(command==='pipelines-promote'){
    id(argument,'pipeline');
    if(typeof values.to!=='string'||values.to.length>200||!/^[a-zA-Z0-9._:-]+(?:\/[a-zA-Z0-9._:-]+)*$/.test(values.to)||values.to.split('/').some(part=>part==='.'||part==='..'))throw Error('Provide --to STAGE_ID or branch/stage.');
    if(values.run!==undefined)id(values.run,'run');
    if(values.source!==undefined&&!/^[a-f0-9]{40}$/.test(values.source))throw Error('Provide --source with the full source commit.');
    if(values['request-id']!==undefined&&!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(values['request-id']))throw Error('Provide a UUID v4 --request-id.');
  }
  if (values.employee !== undefined) id(values.employee,'employee');
  if (values['source-session'] !== undefined && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(values['source-session']))
    throw Error('Provide the original local source-session UUID.');
  if (command === 'tasks-get') id(argument,'task');
  if (values.limit !== undefined && (!/^[0-9]+$/.test(values.limit) || Number(values.limit) < 1 || Number(values.limit) > 100))
    throw Error('--limit must be an integer from 1 to 100.');
  if (values.status !== undefined && !['draft','active','paused','completed'].includes(values.status)) throw Error('Use --status draft|active|paused|completed.');
  if (values.search !== undefined && (!values.search.trim() || values.search.length > 200)) throw Error('--search must contain 1–200 characters.');
  if (values.cursor !== undefined && (!values.cursor || values.cursor.length > 2048)) throw Error('Use the cursor returned by the previous page.');
  if (command === 'soul-set' && !values.file) throw Error('Provide --file UTF8_FILE. An empty file explicitly clears the saved soul.');
  if (command === 'messages-send') {
    id(values.employee,'destination employee'); id(values.task,'destination task');
    if ((values.message === undefined) === (values.file === undefined)) throw Error('Provide exactly one of --message TEXT or --file UTF8_FILE.');
  }
}
function unwrap(response, requestId) {
  if (response?.id !== requestId) throw Error('Tool response identity differs.');
  if (response.error) throw Error(response.error.message || 'Tool request rejected.');
  const result = response.result;
  if (!result || typeof result !== 'object') throw Error('Invalid tool response.');
  const text = result.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') || '';
  if (result.isError) throw Error(text || 'Tool action failed.');
  let value = result._meta?.result ?? result.structuredContent;
  if (value === undefined) {
    try { value = JSON.parse(text.replace(/\n\n\[Tool Execution ID: [^\]]+\]\s*$/, '')); }
    catch { value = result; }
  }
  if (value?.success === false || value?.isError === true) throw Error(value.error || text || 'Tool action failed.');
  return value;
}
async function managementCommand(configPath, control, command, argument, values) {
  validate(command,argument,values);
  if (command.startsWith('access-')) return control(command === 'access-status' ? 'status' : command.slice(7));
  // Explicitly reuse the CLI's authenticated native SDK transport. No fallback,
  // arbitrary endpoint selection, credential output, or mutation replay.
  const request = input => require('./control.cjs').control(configPath,'sdk-request',{},input);
  const directory = await request({method:'GET',path:'/agents'});
  const employee = id(directory.installedEmployeeId,'installed employee');
  let sessionId = values['source-session'];
  const call = async (name,args,risk=1) => {
    const requestId = require('node:crypto').randomUUID();
    return unwrap(await request({method:'POST',path:'/agents/'+employee+'/tools/execute',body:{jsonrpc:'2.0',id:requestId,method:'tools/call',
      params:{name,arguments:{...args,x_aglit_ai_tool_reason:'CLI '+command.replaceAll('-',' '),x_aglit_ai_risk_score:risk}},
      ...(sessionId ? {_meta:{sessionId,conversationSessionId:sessionId}} : {})}}),requestId);
  };
  if (command === 'employees-list') return call('p1_employee',{action:'list',...(values.capacity ? {include_capacity:true} : {})});
  if(command==='pipelines-promote'){
    const selected=await call('p1_pipeline',{action:'get',pipelineId:argument});
    const pipeline=selected.pipeline||selected,run=pipeline.currentRun;
    if(!run||pipeline.activeRunId!==run.id)throw Error('No active Pipeline candidate to promote.');
    if(values.run!==undefined&&values.run!==run.id||values.source!==undefined&&values.source!==run.sourceCommit)
      throw Error('Pipeline candidate changed; refresh before promoting.');
    const requestId=values['request-id']||require('node:crypto').randomUUID();
    const retained=run.promotionReceipts?.find(item=>item.requestId===requestId);
    const expectedRevision=retained?.binding?.expectedRevision??pipeline.gateRevision??0;
    process.stderr.write('One-time promotion '+requestId+' for run '+run.id+' to '+values.to+'\n');
    const result=await call('p1_pipeline',{action:'promote',pipeline_id:argument,run_id:run.id,source_commit:run.sourceCommit,
      environment:values.to,expected_revision:expectedRevision,request_id:requestId,
      x_aglit_ai_approval_request:'Allow this one-time Pipeline promotion while keeping saved gates unchanged?'},85);
    return {request_id:requestId,pipeline_id:argument,run_id:run.id,source_commit:run.sourceCommit,result};
  }
  if (command.startsWith('soul-')) {
    const args = {employee_id:values.employee || employee,section:'prompt'};
    if (command === 'soul-get') return call('p1_system',{action:'get_agent_settings',...args});
    const text = textFile(values.file,16000);
    await call('p1_system',{action:'update_agent_settings',...args,system_prompt:text},40);
    const saved = await call('p1_system',{action:'get_agent_settings',...args});
    if (saved.systemPrompt !== text) throw Error('Soul saved response differs from persisted readback.');
    return {success:true,employeeId:args.employee_id,characters:text.length};
  }
  if (command.startsWith('tasks-')) {
    if (command === 'tasks-get') return values.employee && values.employee !== employee
      ? call('p1_employee',{action:'list_tasks',employee_id:values.employee,search:argument,read_task:true})
      : call('p1_task',{action:'get',taskId:argument});
    const filters = Object.fromEntries(['search','status','cursor'].filter(key => values[key] !== undefined).map(key => [key,values[key]]));
    if (values.limit !== undefined) filters.limit = Number(values.limit);
    return values.employee && values.employee !== employee
      ? call('p1_employee',{action:'list_tasks',employee_id:values.employee,...filters})
      : call('p1_task',{action:'list',summary_only:true,...filters});
  }
  if (command === 'messages-send') {
    const message = values.file === undefined ? values.message : textFile(values.file,20000);
    if (!message.trim() || message.length > 20000) throw Error('Message must contain 1–20000 characters.');
    if (sessionId) {
      const origin = await call('p1_chat',{action:'get',employee_id:employee,session_id:sessionId,
        include_messages:false,include_tool_executions:false,include_full_tool_data:false});
      if (origin.success !== true || !origin.conversation) throw Error('Original caller-owned source chat is unavailable.');
    }
    // Exact task read precedes continuation; the canonical receiver retains
    // task/chat ownership, pauses, capacity checks and signed sender identity.
    const local = values.employee === employee;
    const selected = local ? await call('p1_task',{action:'get',taskId:values.task})
      : await call('p1_employee',{action:'list_tasks',employee_id:values.employee,search:values.task,read_task:true});
    if (!local && selected.tasks?.length !== 1) throw Error('Destination task is unavailable or ambiguous; no message sent.');
    if (!sessionId) {
      const session = await request({method:'POST',path:'/chats/init',body:{employeeId:employee,focus:false,context:'CLI task follow-up audit origin'}});
      sessionId = id(session.sessionId,'source session');
      await call('p1_system',{action:'set_chat_title',title:'CLI task follow-up',createTask:false},10);
    }
    const result = await call(local ? 'p1_task' : 'p1_employee',{action:'continue',...(local ? {} : {employee_id:values.employee}),
      task_id:values.task,objective:message,send_follow_up:true,focus:false},60);
    return {source_session_id:sessionId,queued:result.decision === 'continued' && result.followUpQueued === true,result};
  }
  throw Error('Unknown management command.');
}
function format(command,value) {
  const clean = input => String(input ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g,' ');
  const unavailable = value.unavailable_devices || value.unavailable_owners || [];
  const notes = [value.partial ? 'Partial results; some devices are unavailable.' : '',
    ...unavailable.map(item => 'Unavailable: '+clean(item.employee_name || item.device_name || item.employee_id || item.device_id)+' — '+clean(item.advisory)),
    value.nextCursor || value.next_cursor ? 'Next cursor: '+clean(value.nextCursor || value.next_cursor) : ''].filter(Boolean);
  let lines;
  if (command.startsWith('access-')) lines = ['Anywhere Access: '+(value.enabled ? 'enabled' : 'disabled')+(value.enabled ? value.connected ? ' (connected)' : ' (connecting)' : ''),
    'Computer: '+clean(value.name), 'Device: '+clean(value.deviceId)];
  else if (command === 'employees-list') {
    const rows = [value.self,...(value.teammates || []),...(value.employees || [])].filter(Boolean);
    const seen = new Set();
    lines = ['EMPLOYEE ID\tNAME\tDEVICE',...rows.filter(row => !seen.has(row.employee_id) && seen.add(row.employee_id))
      .map(row => [row.employee_id,row.name,row.device_id || 'unassigned'].map(clean).join('\t'))];
  } else if (command === 'tasks-list') lines = ['TASK\tSTATUS\tEMPLOYEE\tNAME',...(value.tasks || []).map(row =>
    [row.ticketId || row.ticket_id || row.id || row.task_id,row.status,row.employee_name || row.employee_id || 'local',row.name].map(clean).join('\t'))];
  else if (command === 'tasks-get') {
    const task = value.task || value.tasks?.[0]?.task_details || value.tasks?.[0];
    lines = task ? ['Task: '+clean(task.ticketId || task.ticket_id || task.id || task.task_id), 'Name: '+clean(task.name),
      'Status: '+clean(task.status),task.description ? 'Description: '+clean(task.description) : '',value.chatLink ? 'Chat: '+clean(value.chatLink) : ''].filter(Boolean)
      : ['Task unavailable.'];
  } else if (command === 'soul-set') lines = ['Saved soul for '+clean(value.employeeId)+' ('+value.characters+' characters).'];
  else if (command === 'messages-send') lines = [value.queued ? 'Queued task follow-up: '+clean(value.result.selectedTicketId || value.result.selectedTaskId)
    : 'Follow-up not queued: '+clean(value.result.rationale || value.result.decision), 'Source session: '+clean(value.source_session_id)];
  else return JSON.stringify(value,null,2)+'\n';
  return [...lines,...notes].join('\n')+'\n';
}
module.exports = {options,validate,managementCommand,format};
