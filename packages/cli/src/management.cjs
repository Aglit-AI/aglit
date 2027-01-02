'use strict';

const options = {
  'pipelines-promote':['to','run','source','bypass','reason','rebuild','request-id','source-session','json'],
  'pipelines-candidates':['to','json'],
  'pipelines-hotfix':['source','to','reason','source-session','json'],
  'pipelines-deploy':['to','source','bypass','reason','rebuild','request-id','source-session','json'],
  'pipelines-cancel':['to','run','source','source-session','json'],
  'pipelines-retry':['to','run','source','source-session','json'],
  'access-status':['json'], 'access-enable':['json'], 'access-disable':['json','expect-device','dry-run'],
  'teams-check':['json','expect-device','team'],
  'employees-list':['capacity','json'],
  'devices-list':['employee','json'],
  'devices-health':['json'],
  'soul-get':['employee','json'], 'soul-set':['employee','file','json'],
  'messages-send':['employee','task','message','file','source-session','json'],
  'chats-list':['employee','limit','json'],
  'passwords-list':['query','chat','json'],
  'passwords-fill':['website','account','tab','selector','origin','app','window','prompt','chat','timeout','json'],
  'approvals-list':['chat','json'],
  'approvals-approve':['chat','choice','reason','json'],
  'approvals-reject':['chat','reason','json'],
  'chats-get':['employee','last','check','json'],
  'chats-view':['employee','chat','json'],
  'chats-stop':['employee','json'],
  'chats-wait':['any','all-employees','employee','timeout','json'],
  'chats-receipt':['employee','request-id','json'],
  'chats-send':['qa-window','hints','hints-file','employee','chat','message','file','request-id','source-session','provider','model','connection','account','reasoning-effort','json'],
  'tasks-queue':['name','team-concurrency-id','employee-concurrency-id','expected-updated-at','status','task','chat','run','file','source-session','cursor','search','json'],
  'tasks-place':['on-complete','on-complete-file','hints','hints-file','file','status','source-session','json'],
  'tasks-create':['template','input','dry-run','on-complete','on-complete-file','hints','hints-file','employee','team-concurrency-id','team-max-concurrency','employee-concurrency-id','employee-max-concurrency','concurrency-id','concurrency-key','max-concurrency','name','message','file','status','source-session','json'],
  'tasks-send':['employee','message','file','source-session','json'],
  'tasks-park':['employee','source-session','team-concurrency-id','dry-run','json'],
  'tasks-cancel':['employee','source-session','team-concurrency-id','reason','dry-run','json'],
  'tasks-pause':['employee','source-session','json'],
  'tasks-swarm':['minutes','until','limit','employee','team-concurrency-id','employee-concurrency-id','json'],
  'tasks-groups':['apply-group','cursor','employee','team-concurrency-id','employee-concurrency-id','team-max-concurrency','employee-max-concurrency','json'],
  'tasks-assign':['employee','team-concurrency-id','employee-concurrency-id','clear-team-concurrency','clear-employee-concurrency','source-session','json'],
  'tasks-list':['team-concurrency-id','employee-concurrency-id','concurrency-key','concurrency-id','employee','search','status','limit','cursor','json'], 'tasks-get':['employee','capacity','json'],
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
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const requestUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function completionTask(values, fromPlan) {
  const options = [values['on-complete'],values['on-complete-file'],fromPlan].filter(v=>v!==undefined);
  if (!options.length) return;
  if (options.length !== 1) throw Error('Supply one follow-up task.');
  let next = fromPlan;
  if (next === undefined) {
    const json = values['on-complete-file'] === undefined ? values['on-complete'] : textFile(values['on-complete-file'],96000);
    try { next = JSON.parse(json); } catch { throw Error('Provide a JSON object for --on-complete.'); }
  }
  if (!next || typeof next !== 'object' || Object.keys(next).some(k=>!['name','message','status'].includes(k)) ||
      typeof next.name !== 'string' || !next.name.trim() || next.name.length>100 || /[\x00-\x1f\x7f]/.test(next.name) ||
      typeof next.message !== 'string' || !next.message.trim() || next.message.length>20000 ||
      next.name.includes('{{') || next.message.includes('{{') ||
      (next.status !== undefined && !['active','draft'].includes(next.status)))
    throw Error('Supply a follow-up name, literal message and optional active or draft status.');
  return next;
}

function assignmentHints(values, planHints) {
  if (values.hints === '-' && !values._forwardedHints) throw Error('Missing forwarded hints.');
  const supplied = [values.hints,values['hints-file'],planHints].filter(v=>v!==undefined);
  if (!supplied.length) return undefined;
  if (supplied.length !== 1 || values.chat) throw Error('Specify hints once and only for a new chat or task.');
  let list = planHints ?? values._forwardedHints;
  if (list === undefined) {
    const json = values['hints-file'] === undefined ? values.hints : textFile(values['hints-file'],64000);
    try { list = JSON.parse(json); } catch { throw Error('Provide a JSON array of hints.'); }
  }
  if (!Array.isArray(list) || !list.length || list.length>10 ||
      list.some(h=>!h || typeof h!=='object' || Object.keys(h).some(k=>!['text','everyToolCalls'].includes(k)) ||
        typeof h.text!=='string' || !h.text.trim() || h.text.length>1000 ||
        !Number.isSafeInteger(h.everyToolCalls) || h.everyToolCalls<1 || h.everyToolCalls>10000))
    throw Error('Provide 1–10 hints with text (1–1000 characters) and everyToolCalls (integer 1–10000).');
  return list.map(h=>({text:h.text.trim(),everyToolCalls:h.everyToolCalls}));
}

async function readMessage(values, stdinAllowed = false) {
  let message;
  if (stdinAllowed && values.file === '-') {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      const buffer = Buffer.from(chunk);
      size += buffer.length;
      if (size > (process.env.AGLIT_CLI_CHAT_LOCAL_ONLY === '1' ? 184000 : 80000)) throw Error('Message must contain 1–20000 characters.');
      chunks.push(buffer);
    }
    message = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks));
    if (process.env.AGLIT_CLI_CHAT_LOCAL_ONLY === '1') {
      const forwarded = require('./forwarded-chat-message.cjs').decodeForwardedChatMessage(message);
      message = forwarded.message;
      if (forwarded.hints !== undefined) {
        if (values.hints !== '-') throw Error('Unexpected forwarded hints.');
        values._forwardedHints = forwarded.hints;
      }
      // Display label only; never use the remote source as execution authority.
      if (forwarded.sourceSessionId) values._forwardedSourceSessionId = forwarded.sourceSessionId;
    }
    if (typeof message !== 'string') throw Error('Invalid forwarded chat message.');
  } else message = values.file === undefined ? values.message : textFile(values.file,20000);
  if (!message.trim() || message.length > 20000) throw Error('Message must contain 1–20000 characters.');
  return message;
}

function templatePreview(values) {
  return {name:values.name,description:values.message,status:values.status ?? 'draft',
    ...values.templateOptions,...concurrencyFields(values)};
}

function validate(command, argument, values) {
  if (command === 'tasks-create') {
    const options = require('./task-template.cjs').loadTemplate(values);
    if (options) Object.defineProperty(values,'templateOptions',{value:options});
  }
  if (values['expect-device'] !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(values['expect-device']))
    throw Error('Provide the enrolled computer ID from aglit access status.');
  if (command === 'teams-check' && values.team !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(values.team))
    throw Error('Provide the exact team ID from aglit teams list.');
  if (command.startsWith('passwords-')) require('./passwords.cjs').validatePasswords(command,values);
  if (command.startsWith('approvals-')) {
    id(values.chat,'chat');
    if (command !== 'approvals-list') id(argument,'approval');
    if (values.choice !== undefined) id(values.choice,'choice');
    if (values.reason !== undefined && (!values.reason.trim() || values.reason.length > 2000)) throw Error('--reason must contain 1–2000 characters.');
    if (command === 'approvals-reject' && values.reason === undefined) throw Error('Rejecting needs --reason TEXT; the agent receives it.');
  }
  if(['pipelines-cancel','pipelines-retry'].includes(command)){
    id(argument,'pipeline');
    if(values.to!==undefined||command==='pipelines-retry')if(typeof values.to!=='string'||values.to.length>200||!/^[a-zA-Z0-9._:-]+(?:\/[a-zA-Z0-9._:-]+)*$/.test(values.to)||values.to.split('/').some(part=>part==='.'||part==='..'))throw Error('Provide --to STAGE_ID or branch/stage.');
    if(values.run!==undefined)id(values.run,'run');
    if(values.source!==undefined&&!/^[a-f0-9]{40}$/.test(values.source))throw Error('Provide --source with the full source commit.');
  }
  if(command==='pipelines-promote'||command==='pipelines-deploy'){
    id(argument,'pipeline');
    if(typeof values.to!=='string'||values.to.length>200||!/^[a-zA-Z0-9._:-]+(?:\/[a-zA-Z0-9._:-]+)*$/.test(values.to)||values.to.split('/').some(part=>part==='.'||part==='..'))throw Error('Provide --to STAGE_ID or branch/stage.');
    if(values.run!==undefined)id(values.run,'run');
    if(values.source!==undefined&&!/^[a-f0-9]{40}$/.test(values.source))throw Error('Provide --source with the full source commit.');
    if(values.bypass&&(values.source===undefined||typeof values.reason!=='string'||!values.reason.trim()||values.reason.length>500))throw Error('Bypass needs --source FULL_COMMIT and --reason TEXT (1–500 characters).');
    if(values.reason!==undefined&&!values.bypass)throw Error('--reason is only used with --bypass.');
    if((values.bypass||values.rebuild)&&values.run!==undefined)throw Error('Deploying a candidate selects it by --source, not --run.');
  }
  if(command==='pipelines-hotfix'){
    id(argument,'pipeline');
    if(typeof values.source!=='string'||!/^[a-f0-9]{40}$/.test(values.source))throw Error('A hotfix needs --source with the full commit, already on the tracked branch, that Dev verified.');
    if(values.to!==undefined&&(typeof values.to!=='string'||values.to.length>200||!/^[a-zA-Z0-9._:-]+(?:\/[a-zA-Z0-9._:-]+)*$/.test(values.to)))throw Error('Provide --to LANE (for example mac) or branch/stage.');
    if(values.reason!==undefined&&(typeof values.reason!=='string'||!values.reason.trim()||values.reason.length>500))throw Error('--reason must contain 1–500 characters.');
  }
  if(command==='pipelines-candidates'){
    id(argument,'pipeline');
    if(values.to!==undefined&&(typeof values.to!=='string'||values.to.length>200||!/^[a-zA-Z0-9._:-]+(?:\/[a-zA-Z0-9._:-]+)*$/.test(values.to)))throw Error('Provide --to STAGE_ID or branch/stage.');
  }
  if (command==='chats-receipt' && !values['request-id']) throw Error('Provide --request-id UUID');
  if (values['request-id'] !== undefined && !requestUuid.test(values['request-id'])) throw Error('Provide a UUID v4 --request-id.');
  if (values.employee !== undefined) {
    for (const employee of [].concat(values.employee)) id(employee,'employee');
  }
  if (command === 'chats-wait') {
    if (values.any && argument) throw Error('Use CHAT_ID or --any, not both.');
    if (values['all-employees'] && (!values.any || values.employee !== undefined))
      throw Error('Use --all-employees with --any and without --employee.');
  }
  if (values['source-session'] !== undefined && !uuid.test(values['source-session']))
    throw Error('Provide the original local source-session UUID.');
  if (command === 'tasks-get') id(argument,'task');
  if (['tasks-pause','tasks-park','tasks-cancel'].includes(command)) {
    id(values.employee,'task owner');
    id(argument,'task');
  }
  if (command==='tasks-cancel' && (!values.reason?.trim() || values.reason.length>2000))
    throw Error('Use --reason to explain the cancellation in 1–2000 characters.');
  if (['chats-get','chats-stop'].includes(command) || command === 'chats-wait' && !values.any) id(argument,'chat');
  if (values.timeout !== undefined && (!/^[0-9]+$/.test(values.timeout) || Number(values.timeout) < 1 || Number(values.timeout) > 86400))
    throw Error('--timeout must be an integer from 1 to 86400 seconds.');
  if (values.last !== undefined && (!/^[0-9]+$/.test(values.last) || Number(values.last) < 1 || Number(values.last) > 100))
    throw Error('--last must be an integer from 1 to 100.');
  if (command === 'chats-send') {
    if (values['qa-window'] !== undefined) {
      if (values.chat !== undefined) throw Error('--qa-window requires a new dedicated chat.');
      let url;
      try { url = new URL(values['qa-window']); } catch {}
      if (!url || !['http:','https:'].includes(url.protocol) || url.username || url.password)
        throw Error('--qa-window requires an HTTP(S) URL without embedded credentials.');
    }
    if (values.connection !== undefined && values.account !== undefined)
      throw Error('Choose either --connection or --account.');
    if (values.connection !== undefined && !/^(?:account|local|remote):[A-Za-z0-9._:-]{1,250}$/.test(values.connection))
      throw Error('Use a saved --connection ID from aglit models list. Never pass a secret.');
    if (values.account !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._+@-]{0,199}$/.test(values.account))
      throw Error('Use a saved --account name or email, or its --connection ID.');
    if ((values.account || values.connection) && !values.model)
      throw Error('Specify the exact --model to use with this account.');
    if (values.model !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$/.test(values.model))
      throw Error('Provide an exact --model MODEL_ID.');
    if (values.provider !== undefined && !/^[a-z0-9._-]{1,64}$/.test(values.provider))
      throw Error('Provide an exact --provider PROVIDER_ID.');
    if (values['reasoning-effort'] !== undefined && !['low','medium','high','xhigh'].includes(values['reasoning-effort']))
      throw Error('Use --reasoning-effort low|medium|high|xhigh.');
  }
  if (values.limit !== undefined && (!/^[0-9]+$/.test(values.limit) || Number(values.limit) < 1 || Number(values.limit) > 100))
    throw Error('--limit must be an integer from 1 to 100.');
  if (command !== 'tasks-queue' && values.status !== undefined && !['draft','active','paused','ready_for_review','completed'].includes(values.status)) throw Error('Use --status draft|active|paused|ready_for_review|completed.');
  if (values.search !== undefined && (!values.search.trim() || values.search.length > 200)) throw Error('--search must contain 1–200 characters.');
  if (values.cursor !== undefined && (!values.cursor || values.cursor.length > 2048)) throw Error('Use the cursor returned by the previous page.');
  if (command === 'soul-set' && !values.file) throw Error('Provide --file UTF8_FILE. An empty file explicitly clears the saved soul.');
  if (command === 'chats-view' || command === 'chats-send' && values.chat !== undefined) {
    if (!values.chat || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(values.chat) || values.chat === 'hidden')
      throw Error('Provide an exact existing chat ID.');
  }
  if (command === 'tasks-place' && (!values.file || (values.status!==undefined && values.status!=='active')))
    throw Error('Use tasks place --file PLAN.json to preview. Add --status active only to submit.');
  if (command === 'tasks-assign') {
    id(argument,'task');
    if (!['team','employee'].some(scope => values[scope+'-concurrency-id'] || values['clear-'+scope+'-concurrency']))
      throw Error('Specify a concurrency ID or a clear option.');
    for (const scope of ['team','employee'])
      if (values[scope+'-concurrency-id'] && values['clear-'+scope+'-concurrency']) throw Error('Choose set or clear for each scope.');
  }
  if (command === 'tasks-groups') {
    if (values['apply-group'] !== undefined)
      require('./task-template.cjs').applyGroup(values);
    const team = values['team-concurrency-id'], personal = values['employee-concurrency-id'];
    if (team && personal || Boolean(personal) !== Boolean(values.employee) || values.cursor && (team || personal))
      throw Error('Select one group. Employee groups require --employee. Use --cursor only for listing all groups.');
  }
  if (command === 'tasks-swarm') require('./swarm-report.cjs').windowOptions(values);
  if (['tasks-create','tasks-list','tasks-swarm','tasks-park','tasks-cancel','tasks-groups','tasks-assign'].includes(command)) {
    const ids = ['team-concurrency-id','concurrency-key','concurrency-id'].filter(key => values[key] !== undefined);
    if (ids.length > 1) throw Error('Use one team concurrency ID.');
    for (const [scope,group] of [['team',values[ids[0]]],['employee',values['employee-concurrency-id']]]) {
      if (group !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(group)) throw Error('Invalid concurrency ID.');
      const limit = values[scope+'-max-concurrency'] ?? (scope === 'team' ? values['max-concurrency'] : undefined);
      if (limit !== undefined && (!group || (!(command === 'tasks-groups' && limit === 'unlimited') && (!/^(?:0|[1-9][0-9]*)$/.test(limit) || !Number.isSafeInteger(Number(limit))))))
        throw Error('Provide the matching '+scope+' concurrency ID and a nonnegative safe integer limit.');
    }
    if (values['team-max-concurrency'] !== undefined && values['max-concurrency'] !== undefined)
      throw Error('Use one team concurrency limit.');
  }
  if (command === 'tasks-create') {
    if (!values.name?.trim()) throw Error('Provide --name for the task.');
    if (values.status !== undefined && !['draft','active'].includes(values.status))
      throw Error('New tasks accept --status draft or active.');
  }
  if (['messages-send','tasks-send'].includes(command)) {
    if (command === 'messages-send') id(values.employee,'destination employee');
    id(command === 'tasks-send' ? argument : values.task,'destination task');
  }
  if (['messages-send','tasks-send','tasks-create','chats-send'].includes(command)) {
    if ((values.message === undefined) === (values.file === undefined)) throw Error('Provide exactly one of --message TEXT or --file UTF8_FILE.');
  }
}
function unwrap(response, requestId) {
  if (response?.id !== requestId) throw Error('Tool response identity differs.');
  if (response.error) throw Error(response.error.message || 'Tool request rejected.');
  const result = response.result;
  if (!result || typeof result !== 'object') throw Error('Invalid tool response.');
  const text = result.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') || '';
  if (result.isError) throw Error(text.replace(/\n\n\[Tool Execution ID: [^\]]+\]\s*$/, '') || 'Tool action failed.');
  let value = result._meta?.result ?? result.structuredContent;
  if (value === undefined) {
    try { value = JSON.parse(text.replace(/\n\n\[Tool Execution ID: [^\]]+\]\s*$/, '')); }
    catch { value = result; }
  }
  if (value?.success === false || value?.isError === true) throw Error(value.error || text || 'Tool action failed.');
  return value;
}
async function callInstalledTool(request, employee, reason, name, args, risk = 1, sessionId = 'hidden') {
  const requestId = require('node:crypto').randomUUID();
  return unwrap(await request({method:'POST',path:'/agents/'+employee+'/tools/execute',body:{jsonrpc:'2.0',id:requestId,method:'tools/call',
    params:{name,arguments:{...args,x_aglit_ai_tool_reason:reason,x_aglit_ai_risk_score:risk,__userInitiated:true}},
    _meta:{source:'user',stream:false,sessionId,conversationSessionId:sessionId}}}),requestId);
}

// A run reported "interrupted" still owns its turn but has no live provider: update
// recovery or the task runtime relaunches it. Treat it as final only if it stays that way.
const INTERRUPTED_GRACE_MS = 120_000, INTERRUPTED_RECHECK_MS = 5_000;
// Recent-chat scans are expensive on busy employees. Only local legacy
// runtimes that omit the selected chat's execution state need a listing.
async function chatState(conversation, employeeId, readLocal, signal) {
  const executionStatus = [conversation.executionStatus,conversation.sessionContext?.executionStatus]
    .find(status => status && status !== 'unknown');
  if (executionStatus) return {executionStatus};
  let summary;
  if (readLocal && !signal?.aborted) {
    try {
      const {summaries} = await readLocal({action:'list',employee_id:employeeId,limit:100});
      summary = summaries?.find(row => row.id === conversation.id);
    } catch (error) { if (!signal?.aborted) throw error; }
  }
  return {executionStatus:summary?.executionStatus ?? 'unknown',summary};
}

async function waitForChat(configPath, request, employeeId, sessionId, timeout) {
  const signal = AbortSignal.timeout(timeout * 1000);
  const call = args => callInstalledTool(input => request({...input,signal}),employeeId,'Read chat execution status','p1_chat',args);
  let executionStatus, interruptedSince = null;
  const result = outcome => ({sessionId,employeeId,executionStatus:executionStatus ?? 'unknown',outcome});
  async function readStatus() {
    const {conversation} = await call({action:'get',employee_id:employeeId,session_id:sessionId,
      include_messages:false,include_tool_executions:false});
    if (conversation?.id !== sessionId) throw Error('The runtime did not return the selected chat.');
    ({executionStatus} = await chatState(conversation,employeeId,call));
    if (executionStatus === 'interrupted') {
      interruptedSince ??= Date.now();
      return Date.now() - interruptedSince >= INTERRUPTED_GRACE_MS ? result('blocked_or_failed') : undefined;
    }
    interruptedSince = null;
    if (['completed','finished'].includes(executionStatus)) return result('finished');
    if (['blocked','failed','unfinished'].includes(executionStatus)) return result('blocked_or_failed');
    if (!['running','queued','resuming'].includes(executionStatus)) throw Error('The runtime did not provide a recognized chat execution status.');
  }
  const refreshEvents = new Set(['connected','session_activity','session_finalized','session_stop','session_provider_released',
    'message_stream_end','history_refresh','approval_required','session_paused','error']);
  // Returns a final result, or throws when the stream ends or the runtime goes away.
  async function follow(connection, armRecheck) {
    const response = await require('./control.cjs').control(configPath,'chat-events',{sessionId,employeeId,signal:connection});
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
      await response.body?.cancel();
      throw Error('Chat event stream unavailable (HTTP '+response.status+').');
    }
    reconnect.connected();
    const decoder = new TextDecoder();
    const maxFrame = 2 * 1024 * 1024;
    let buffer = '', skipping = false;
    const check = async () => {
      const terminal = await readStatus();
      if (!terminal && interruptedSince !== null) armRecheck();
      return terminal;
    };
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk,{stream:true});
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        if (skipping || boundary.index > maxFrame) {
          // Status waits only need a wakeup. Skip giant replay or media frames,
          // then read the authenticated execution status in case it changed.
          buffer = buffer.slice(boundary.index + boundary[0].length);
          skipping = false;
          const terminal = await check();
          if (terminal) return terminal;
          continue;
        }
        const data = buffer.slice(0,boundary.index).split(/\r?\n/)
          .filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /,'')).join('\n');
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (!data) continue;
        const event = JSON.parse(data);
        if (!refreshEvents.has(event.type)) continue;
        const terminal = await check();
        if (terminal) return terminal;
      }
      if (skipping || buffer.length > maxFrame) {
        skipping = true;
        buffer = buffer.slice(-3); // Preserve a CRLF boundary split across chunks.
      }
    }
    throw Error('Chat event stream disconnected before the chat stopped.');
  }
  const reconnect = require('./wait-reconnect.cjs').reconnectPolicy(signal);
  try {
    for (;;) {
      // Each connection starts with a status read, which also catches a chat that
      // stopped while the runtime was restarting. While the chat is interrupted, end
      // the connection every few seconds to read its status again.
      const recheck = new AbortController();
      let timer;
      const armRecheck = () => { timer ??= setTimeout(() => recheck.abort(), INTERRUPTED_RECHECK_MS); };
      try {
        const terminal = await readStatus();
        if (terminal) return terminal;
        if (interruptedSince !== null) armRecheck();
        const final = await follow(AbortSignal.any([signal, recheck.signal]), armRecheck);
        if (final) return final;
      } catch (error) {
        if (signal.aborted) return result('timeout');
        if (!recheck.signal.aborted) await reconnect.after(error);
      } finally {
        clearTimeout(timer);
        recheck.abort();
      }
    }
  } catch (error) {
    if (signal.aborted) return result('timeout');
    throw error;
  }
}

// The roster is read live from every enrolled computer, so a computer whose app is
// restarting, or one dropped relay request, hides its employees from a single read.
// Read again before giving up, then name the computer and the reason.
const refusedAdvisory = /enrollment_pairing_required|enrollment_restore_denied|Complete existing private-device authentication/;
function unavailableReason(advisory) {
  const text = String(advisory ?? '').replace(/\s+/g,' ').trim();
  if (/enrollment_pairing_required|enrollment_restore_denied/.test(text))
    return 'refused this computer’s key and must be paired with it again (Console → that computer → pair using its local code)';
  if (/Complete existing private-device authentication/.test(text)) return 'is waiting for its Remote Access code from this computer';
  if (/receiver_failed|HTTP 5\d\d/.test(text)) return 'is not answering: its Aglit app is restarting or not running';
  if (/abort|timed? ?out/i.test(text)) return 'did not answer in time: it is offline, asleep or busy';
  if (/fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|network/i.test(text)) return 'could not be reached over the network';
  return 'is unavailable (' + text.slice(0,200) + ')';
}
function knownEmployeesPath(configPath) { return require('node:path').join(require('node:path').dirname(configPath),'employee-devices.json'); }
// Names and device IDs from the last successful roster. Only used to name the
// unreachable computer; routing and access always come from a live roster.
function readKnownEmployees(configPath) {
  try {
    const value = JSON.parse(require('node:fs').readFileSync(knownEmployeesPath(configPath),'utf8'));
    return value?.version === 1 && value.employees && typeof value.employees === 'object' ? value.employees : {};
  } catch { return {}; }
}
function rememberEmployees(configPath, known, rows) {
  let changed = false;
  for (const row of rows) {
    if (typeof row.employee_id !== 'string' || typeof row.device_id !== 'string') continue;
    const name = typeof row.name === 'string' ? row.name.slice(0,100) : null;
    const previous = known[row.employee_id];
    if (previous?.deviceId === row.device_id && previous.name === name) continue;
    known[row.employee_id] = {deviceId:row.device_id,name}; changed = true;
  }
  if (!changed) return;
  try {
    const fs = require('node:fs'), file = knownEmployeesPath(configPath), temporary = file+'.'+process.pid+'.tmp';
    fs.writeFileSync(temporary,JSON.stringify({version:1,employees:known}),{mode:0o600});
    fs.renameSync(temporary,file);
  } catch { /* A missing cache only makes the next failure message less specific. */ }
}
// One hidden chat per employee records this CLI's task follow-ups. Each follow-up used to
// leave its own chat folder on the sending computer (hundreds on a busy one). The runtime
// only uses that chat to record the tool call, so it is reused until it holds this many.
const FOLLOW_UP_SOURCE_CHAT_USES = 100;
function followUpSourceChatPath(configPath) { return require('node:path').join(require('node:path').dirname(configPath),'follow-up-source-chats.json'); }
function readFollowUpSourceChats(configPath) {
  try {
    const value = JSON.parse(require('node:fs').readFileSync(followUpSourceChatPath(configPath),'utf8'));
    return value?.version === 1 && value.chats && typeof value.chats === 'object' ? value.chats : {};
  } catch { return {}; }
}
function rememberFollowUpSourceChat(configPath, chats, employee, sessionId, uses) {
  try {
    const fs = require('node:fs'), file = followUpSourceChatPath(configPath), temporary = file+'.'+process.pid+'.tmp';
    fs.writeFileSync(temporary,JSON.stringify({version:1,chats:{...chats,[employee]:{sessionId,uses}}}),{mode:0o600});
    fs.renameSync(temporary,file);
  } catch { /* Without the record the next follow-up starts a new source chat, as before. */ }
}
async function resolveEmployeeDevice(call, configPath, target) {
  const known = readKnownEmployees(configPath), delays = [0,1500,4000];
  let roster, rows = [], attempts = 0;
  for (const delay of delays) {
    if (delay) await new Promise(resolve => setTimeout(resolve,delay));
    attempts++;
    try {
      roster = await call('p1_employee',{action:'list'});
    } catch (error) {
      if (attempts === delays.length || ![502,503,504].includes(error?.status)) throw error;
      continue;
    }
    const reachable = [...(roster.employees ?? []), ...(roster.teammates ?? [])].filter(row => row.device_id);
    rememberEmployees(configPath,known,reachable);
    rows = reachable.filter(row => row.employee_id === target);
    if (rows.length) break;
    // Only a computer that may answer the next read is worth another read.
    const last = known[target], unavailable = roster.unavailable_devices ?? [];
    const candidates = last ? unavailable.filter(row => !row.device_id || row.device_id === last.deviceId) : unavailable;
    if (!candidates.some(row => !refusedAdvisory.test(String(row.advisory ?? '')))) break;
  }
  const devices = [...new Set(rows.map(row => row.device_id))];
  if (devices.length === 1) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(devices[0])) throw Error('The employee’s computer has an invalid device ID. Check aglit devices list.');
    return devices[0];
  }
  if (devices.length > 1)
    throw Error('Employee '+target+' is registered on '+devices.length+' computers: '+
      rows.map(row => (row.name || 'unnamed')+' ('+row.device_id+')').join(', ')+
      '. Remove the stale registration in Console → Devices, then retry.');
  const unavailable = roster?.unavailable_devices ?? [], last = known[target];
  const tried = attempts > 1 ? ' Tried '+attempts+' times.' : '';
  const own = last && unavailable.find(row => row.device_id === last.deviceId);
  if (own) throw Error((last.name || own.device_name || 'That employee’s computer')+' '+unavailableReason(own.advisory)+'.'+tried+' Device '+last.deviceId+'.');
  const account = unavailable.find(row => !row.device_id);
  if (account) throw Error('This computer could not read the account’s computers ('+String(account.advisory ?? '').slice(0,200)+').'+tried+' Retry shortly.');
  if (unavailable.length)
    throw Error('No reachable computer has employee '+target+'.'+tried+' Unreachable now: '+
      unavailable.map(row => (row.device_name || row.device_id)+' '+unavailableReason(row.advisory)).join('; ')+'.');
  throw Error('No enrolled computer has employee '+target+'. Check the ID with aglit employees list.');
}

async function managementCommand(configPath, control, command, argument, values, question, verifyGuest) {
  validate(command,argument,values);
  if (command === 'teams-check' || command === 'access-disable') {
    const expected = values['expect-device'];
    const preflight = command === 'teams-check' || expected || values['dry-run'] || verifyGuest;
    const before = preflight ? await control('status') : null;
    verifyGuest?.(before);
    if (expected && before.deviceId !== expected)
      throw Error('Device ID mismatch. No change made. Run aglit access status on the intended computer.');
    if (command === 'teams-check') {
      const { isEnrolledClient } = require('./setup-readiness.cjs');
      const ready = isEnrolledClient(before) ? isEnrolledClient : state => state.enabled === true && state.connected === true;
      if (!before.deviceId || !ready(before))
        throw Error('Enroll this computer as a client or connect Remote Control before verifying its team. Check aglit access status.');
      const result = await control('teams',{expectedDeviceId:before.deviceId}).catch(error => {
        if (/Unknown Computer Use command or field/.test(error.message))
          throw Error('Update this computer’s Desktop to verify roster trust. Team assignment alone is available in aglit teams list.');
        throw error;
      });
      if (result?.deviceId !== before.deviceId || !result.teamId || !['matched','different','unavailable'].includes(result.roster))
        throw Error('This computer did not return a verifiable team. Check the device in Teams.');
      const after = await control('status');
      verifyGuest?.(after);
      if (after.deviceId !== before.deviceId || after.email !== before.email || after.accountSession !== before.accountSession ||
          !ready(after) || after.teamId !== before.teamId)
        throw Error('The computer changed during verification. Run aglit teams check again.');
      const destination = !values.team || values.team === result.teamId;
      const registered = after.teamId === result.teamId || (after.teamId == null && result.personal === true);
      const next = !destination ? (result.manager
        ? 'This computer manages its current team. Choose another computer before transferring.'
        : 'Keep access enabled. The owner can look up this ID in Teams → Members → Transfer → Find computer.')
        : result.needsManagerApproval ? 'Run aglit init interactively on this computer. Confirm the first roster in Desktop and check again.'
        : result.roster === 'different' ? 'This computer still has a different team roster. Use a trusted computer in the destination to approve enrollment. Do not repeat the transfer.'
        : result.roster === 'unavailable' ? 'Could not verify the roster. Check connectivity and Security in the destination before retrying.'
        : !registered ? 'Run aglit init on this computer to confirm its assignment, then check again.' : null;
      return {deviceId:result.deviceId, teamId:result.teamId, teamName:result.teamName, manager:result.manager,
        registeredTeamId:after.teamId ?? null, personal:result.personal, roster:result.roster,
        needsManagerApproval:result.needsManagerApproval === true, verified:!next, next};
    }
    if (values['dry-run']) return {dryRun:true, deviceId:before.deviceId, name:before.name,
      enabled:before.enabled, connected:before.connected, teamId:before.teamId ?? null};
    // Pin guarded requests inside the owning runtime. Never resend a disconnect on a lost reply.
    const result = await control('disable',expected ? {expectedDeviceId:expected} : {}).catch(error => {
      if (/Unknown Computer Use command or field/.test(error.message))
        throw Error('Update Desktop to use --expect-device. No unguarded disconnect was sent.');
      throw Error(error.message+' Check aglit access status locally before retrying.');
    });
    if (result?.enabled !== false || result.connected !== false ||
        (expected && result.deviceId !== expected))
      throw Error('Local disconnection was not confirmed. Check aglit access status on the original computer.');
    return result;
  }
  if (command.startsWith('access-')) return control(command === 'access-status' ? 'status' : command.slice(7));
  // Keep the roster as the source of enrolled targets. Guest metadata never creates a target.
  const roster = command === 'devices-list' && !values.employee ? await control('devices-list') : null;
  // Explicitly reuse the CLI's authenticated native SDK transport. No fallback,
  // arbitrary endpoint selection, credential output, or mutation replay.
  const request = input => require('./control.cjs').control(configPath,'sdk-request',{},input);
  const directory = await request({method:'GET',path:'/agents'}).catch(error => {
    if (roster) return null;
    throw error;
  });
  if (!directory && roster) return roster;
  const employee = id(directory.installedEmployeeId,'installed employee');
  if (command.startsWith('passwords-')) return require('./passwords.cjs').passwordsCommand({request,employee,command,values});
  let sessionId = values['source-session'];
  // A chat's terminal names its chat. Pipeline changes from it are the chat's,
  // so approved Production steps can tell an agent's cancel from its owner's.
  if (sessionId === undefined && command.startsWith('pipelines-') && process.env.AGLIT_EMPLOYEE_ID === employee &&
      /^[A-Za-z0-9-]{8,128}$/.test(process.env.AGLIT_SESSION_ID || '')) sessionId = process.env.AGLIT_SESSION_ID;
  const call = (name,args,risk) => callInstalledTool(request,employee,'CLI '+command.replaceAll('-',' '),name,args,risk,sessionId);
  if (roster) {
    const inventory = await call('p1_employee',{action:'list_devices'}).catch(() => null);
    const owners = new Map((inventory?.employees ?? []).map(owner => [owner.device_id, owner]));
    return {...roster, devices: roster.devices.map(row => {
      const owner = owners.get(row.device_id);
      if (!owner?.hostName || owner.employee_id !== row.employee_id) return row;
      return {...row, hostName:owner.hostName, hostEnvironment:owner.hostEnvironment, guests:owner.guests};
    })};
  }
  if (command === 'chats-wait' && values.any) {
    let employees = [...new Set([].concat(values.employee ?? employee))];
    if (values['all-employees']) {
      const roster = await call('p1_employee',{action:'list'});
      employees = [...new Set([employee,...[roster.self,...(roster.employees ?? []),...(roster.teammates ?? [])]
        .filter(Boolean).map(row => id(row.employee_id,'employee'))])];
    }
    if (employees.length > 1)
      return require('./chat-attention-wait.cjs').waitForEmployees(employees,Number(values.timeout ?? 300));
    values = {...values,employee:employees[0]};
  }
  const target = values.employee || employee;
  async function ensureSourceSession(title) {
    if (sessionId) {
      const origin = await call('p1_chat',{action:'get',employee_id:employee,session_id:sessionId,
        include_messages:false,include_tool_executions:false,include_full_tool_data:false});
      if (origin.success !== true || !origin.conversation) throw Error('Original caller-owned source chat is unavailable.');
      return;
    }
    // A created task reports back into its own source chat, so only follow-ups share one.
    const reusable = title === 'CLI task follow-up';
    const chats = reusable ? readFollowUpSourceChats(configPath) : {};
    const kept = Object.hasOwn(chats,employee) ? chats[employee] : undefined;
    if (typeof kept?.sessionId === 'string' && /^[A-Za-z0-9-]{8,128}$/.test(kept.sessionId) &&
        Number.isInteger(kept.uses) && kept.uses > 0 && kept.uses < FOLLOW_UP_SOURCE_CHAT_USES) {
      // Read before sessionId is set, so the check itself is not recorded in the chat.
      const origin = await call('p1_chat',{action:'get',employee_id:employee,session_id:kept.sessionId,
        include_messages:false,include_tool_executions:false,include_full_tool_data:false}).catch(() => null);
      if (origin?.success === true && origin.conversation?.id === kept.sessionId) {
        sessionId = kept.sessionId;
        rememberFollowUpSourceChat(configPath,chats,employee,sessionId,kept.uses + 1);
        return;
      }
    }
    const session = await request({method:'POST',path:'/chats/init',body:{employeeId:employee,focus:false,context:title}});
    sessionId = id(session.sessionId,'source session');
    await call('p1_system',{action:'set_chat_title',title,createTask:false},10);
    if (reusable) rememberFollowUpSourceChat(configPath,chats,employee,sessionId,1);
  }

  async function forwardHeldPipelineCommand() {
    const selected=await call('p1_pipeline',{action:'get',pipelineId:argument});
    const local=selected.pipeline||selected;
    if(!local?.admissionHold)return null;
    const label=(local.name||argument)+' ('+argument+')';
    if(process.env.AGLIT_CLI_PIPELINE_LOCAL_ONLY==='1')
      throw Error('This computer does not run pipeline '+label+': '+local.admissionHold+'. The command was already forwarded here once; check aglit pipelines devices for the computer that runs it.');
    process.stderr.write('This computer does not run '+label+': '+local.admissionHold+'\nFinding the computer that runs it…\n');
    const roster=await call('p1_employee',{action:'list'});
    const own=roster.self?.device_id;
    const peers=new Map();
    for(const row of [...(roster.employees??[]),...(roster.teammates??[])]){
      if(typeof row.device_id!=='string'||row.device_id===own||peers.has(row.device_id)||typeof row.employee_id!=='string')continue;
      peers.set(row.device_id,{deviceId:row.device_id,employeeId:row.employee_id,name:row.device_name||row.name||row.device_id});
    }
    const crypto=require('node:crypto');
    const reads=await Promise.allSettled([...peers.values()].map(async peer=>{
      const requestId=crypto.randomUUID();
      const response=await control('remote-pipeline-get',{deviceId:peer.deviceId,employeeId:peer.employeeId,pipelineId:argument,requestId,signal:AbortSignal.timeout(20000)});
      const value=unwrap(response,requestId);
      return {...peer,pipeline:value?.pipeline||value};
    }));
    const live=[],missed=[];
    reads.forEach((read,index)=>{
      const peer=[...peers.values()][index];
      if(read.status==='rejected'){missed.push(peer.name+' ('+String(read.reason?.message||read.reason).slice(0,160)+')');return;}
      if(read.value.pipeline?.id===argument&&!read.value.pipeline.admissionHold)live.push(read.value);
    });
    if(!live.length)throw Error('No reachable computer runs pipeline '+label+'. This computer holds it: '+local.admissionHold+'.'+
      (missed.length?' Not reached: '+missed.join('; ')+'.':''));
    if(live.length>1)throw Error('More than one computer runs pipeline '+label+': '+live.map(peer=>peer.name).join(', ')+'. Resolve the duplicate controller before changing it.');
    const controller=live[0];
    const inventory=await control('ssh-discover');
    const platform=inventory.devices?.find(row=>row.device_id===controller.deviceId)?.platform;
    const windows=['win','win32','windows'].includes(platform);
    if(!windows&&!['mac','macos','darwin','linux'].includes(platform))
      throw Error(controller.name+' runs pipeline '+label+', but its SSH platform is unknown. Run the command there; check aglit ssh list.');
    // A promotion or deploy keeps one request ID on both computers, so a retry stays idempotent.
    const forwardedValues={...values};
    if(['pipelines-promote','pipelines-deploy'].includes(command)&&!forwardedValues['request-id'])forwardedValues['request-id']=crypto.randomUUID();
    const quote=value=>{
      const text=String(value);
      if(!windows)return "'"+text.replace(/'/g,"'\\''")+"'";
      if(/["%!^\r\n]/.test(text))throw Error('That value cannot be forwarded to a Windows computer; run the command on '+controller.name+'.');
      return '"'+text+'"';
    };
    const remote=['pipelines',command.slice('pipelines-'.length),quote(argument)];
    for(const key of options[command]){
      // The chat that ran this command is on this computer; the controller cannot verify it.
      if(key==='source-session'||forwardedValues[key]===undefined||forwardedValues[key]===false)continue;
      remote.push('--'+key);
      if(forwardedValues[key]!==true)remote.push(quote(forwardedValues[key]));
    }
    const {name}=require('./environment.cjs').current();
    const launcher=name==='production'?'aglit':'aglit-'+name;
    const args=' --environment '+name+' '+remote.join(' ');
    const shell=windows?'cmd.exe /d /s /c "set AGLIT_CLI_PIPELINE_LOCAL_ONLY=1&&'+launcher+'.cmd'+args+'"'
      :'PATH="$HOME/.local/bin:$PATH"; AGLIT_CLI_PIPELINE_LOCAL_ONLY=1 '+launcher+args;
    process.stderr.write('Running it on '+controller.name+' ('+controller.deviceId+'), which runs this pipeline'+
      (forwardedValues['request-id']?'; request '+forwardedValues['request-id']:'')+'.\n');
    if(sessionId)process.stderr.write(controller.name+' records this as a command from its own terminal, not from this chat.\n');
    // A thrown error means the private connection never opened, so nothing ran there.
    // A command that ran and failed reports through its exit code and is not repeated.
    await require('./ssh.cjs').sshCommand(control,controller.deviceId,{command:shell},question);
    return {forwarded:true};
  }

  if (command.startsWith('chats-')) {
    const sending = command === 'chats-send';
    if (sending && sessionId) await ensureSourceSession('CLI chat message');
    let message = sending ? await readMessage(values, true) : undefined;
    // Build once before forwarding, so local and remote chats receive the same instructions.
    if (sending && values['qa-window'] !== undefined) {
      const target = JSON.stringify(new URL(values['qa-window']).href);
      message = [
        'Dedicated read-only browser QA. Respect reservations and holds. Stop if busy or unavailable.',
        'Use only p1_browser_use execute with a title. No user tabs, focus actions or fallback.',
        'const browser = await cua.getBrowser(); const qa = await browser.openQAWindow('+target+');',
        'Use only qa.tab. Check the intended guest is signed out. After load require (await qa.check()).ready',
        'before and after interaction. For an embedded same-origin guest check qa.check("iframe") too.',
        'Stop on hidden, blocked or stalled. Report actual build, viewport, frame timestamps and separate app progress.',
        'Always await qa.close() and report confirmed closure, even on failure. Never reopen on uncertain cleanup.',
        '',message
      ].join('\n');
      if (message.length > 20000) throw Error('Shorten the QA message to fit the 20000 character limit.');
    }
    const hints = sending ? assignmentHints(values) : undefined;
    const messageId = sending ? values['request-id'] || require('node:crypto').randomUUID() : undefined;
    const sourceSessionLabel = sessionId || values._forwardedSourceSessionId;
    const remoteGet = command === 'chats-get' && target !== employee;
    if (target !== employee && process.env.AGLIT_CLI_CHAT_LOCAL_ONLY === '1')
      throw Error('The selected device does not own that employee.');
    const forwardRemoteChat = async () => {
      const inventory = await control('ssh-discover');
      const platformOf = device => inventory.devices?.find(row => row.device_id === device)?.platform;
      // A live roster reads every enrolled computer. Ten delegated reads at once
      // made seventy private requests before any SSH opened and timed out together
      // on Mike (2026-12-07). Route to the computer that last had the employee when
      // the account still lists it; that computer refuses an employee it no longer
      // owns before reading or sending anything, and the live roster decides then.
      const known = readKnownEmployees(configPath)[target]?.deviceId;
      const cached = typeof known === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(known) && platformOf(known) ? known : undefined;
      let device = cached ?? await resolveEmployeeDevice(call,configPath,target);
      const {name} = require('./environment.cjs').current();
      const launcher = name === 'production' ? 'aglit' : 'aglit-'+name;
      const remote = ['chats',command.slice(6),...(argument ? [argument] : []),'--employee',target];
      if (values.any) remote.push('--any');
      if (values.check) remote.push('--check');
      if (values.last) remote.push('--last',values.last);
      if (values.timeout) remote.push('--timeout',values.timeout);
      if (command==='chats-receipt') remote.push('--request-id',values['request-id']);
      if (sending) remote.push('--file','-','--request-id',messageId);
      if (hints) remote.push('--hints','-');
      for (const key of ['provider','model','connection','account','reasoning-effort']) {
        if (values[key]) remote.push('--'+key,values[key]);
      }
      if (values.chat) remote.push('--chat',values.chat);
      if (values.limit) remote.push('--limit',values.limit);
      if (values.json) remote.push('--json');
      const args = ' --environment '+name+' '+remote.join(' ');
      const shellFor = device => {
        const platform = platformOf(device);
        if (['win','win32','windows'].includes(platform))
          return 'cmd.exe /d /s /c "set AGLIT_CLI_CHAT_LOCAL_ONLY=1&&'+launcher+'.cmd'+args+'"';
        if (['mac','macos','darwin','linux'].includes(platform))
          return 'PATH="$HOME/.local/bin:$PATH"; AGLIT_CLI_CHAT_LOCAL_ONLY=1 '+launcher+args;
        throw Error('Cannot determine the selected computer’s SSH platform. Check aglit ssh list.');
      };
      if (sending) process.stderr.write('Chat request '+messageId+'\n');
      const forward = () => require('./ssh.cjs').sshCommand(control,device,{command:shellFor(device)},question,sending ? require('./forwarded-chat-message.cjs').encodeForwardedChatMessage(message,sourceSessionLabel,hints) : undefined);
      // A thrown error means the private connection never opened, so nothing ran on
      // the other computer and nothing was sent. Open it once more; a command that
      // ran and failed reports through its exit code instead and is not repeated.
      const attempt = () => forward().catch(async error => {
        if (/Remote Access code|security code|macOS client/.test(error?.message ?? '')) throw error;
        await new Promise(resolve => setTimeout(resolve,2000));
        return forward();
      });
      const result = await attempt().catch(async error => {
        if (!cached || /Remote Access code|security code|macOS client/.test(error?.message ?? '')) throw error;
        return {failed:error};
      });
      if (cached && (result?.failed || result?.exit_code !== 0)) {
        // The remembered computer was unreachable or refused. Only a live roster
        // that places the employee elsewhere justifies running the command again.
        const live = await resolveEmployeeDevice(call,configPath,target).catch(error => { throw result?.failed ?? error; });
        if (live === cached) { if (result?.failed) throw result.failed; return {forwarded:true}; }
        device = live; process.exitCode = 0;
        await attempt();
      }
      return {forwarded:true};
    };
    const remoteList = command === 'chats-list' && target !== employee;
    if (target !== employee && !remoteGet && (!remoteList || !directory.supportsOwnerChatRead))
      return forwardRemoteChat();
    if (command==='chats-receipt') return require('./chat-receipts.cjs').record(configPath,employee,values['request-id']);
    // Read on the enrolled peer directly. SSH remains the single dispatch path
    // for writes. Never retry a rejected read on another transport.
    let includeTodos = values.check === true;
    const ownerRead = async (deviceId, action, limit, signal, page) => {
      const requestId = require('node:crypto').randomUUID();
      return unwrap(await control('remote-chat-read',{deviceId,employeeId:target,requestId,action,limit,signal,
        includeTodos:includeTodos && !page?.message_cursor && !page?.message_offset,
        sessionId:argument,messageCursor:page?.message_cursor,messageOffset:page?.message_offset}),requestId);
    };
    if (command === 'chats-wait') return values.any
      ? require('./chat-attention-wait.cjs').waitForAnyChat(configPath,request,employee,Number(values.timeout ?? 300),callInstalledTool)
      : waitForChat(configPath,request,employee,argument,Number(values.timeout ?? 300));
    if (command === 'chats-stop') {
      // The runtime accepts any ID, so confirm the chat exists before stopping it.
      const {conversation} = await call('p1_chat',{action:'get',employee_id:employee,session_id:argument,
        include_messages:false,include_tool_executions:false});
      if (conversation?.id !== argument) throw Error('This computer does not have that chat.');
      await call('p1_system',{action:'stop_session',sessionId:argument});
      const read = args => call('p1_chat',args);
      const {conversation:stopped} = await read({action:'get',employee_id:employee,session_id:argument,
        include_messages:false,include_tool_executions:false});
      if (stopped?.id !== argument) throw Error('The runtime did not return the selected chat.');
      const {executionStatus} = await chatState(stopped,employee,read);
      return {success:true,employeeId:employee,sessionId:argument,executionStatus};
    }
    if (command === 'chats-view') {
      const {conversation} = await call('p1_chat',{action:'get',employee_id:employee,session_id:values.chat,
        include_tool_executions:false,include_full_tool_data:false,message_limit:20});
      if (conversation?.id !== values.chat || !Array.isArray(conversation.messages))
        throw Error('The runtime did not return the selected chat.');
      const context = conversation.sessionContext ?? {};
      const settings = context.providerSettings ?? {};
      const {executionStatus,summary} = await chatState(conversation,employee,args => call('p1_chat',args));
      const blocked = executionStatus === 'blocked' || executionStatus === 'paused' ||
        conversation.hasPendingApproval === true || summary?.hasPendingApproval === true || conversation.pausedAction?.status === 'pending' ||
        conversation.metadata?.hasPendingApproval === true;
      return {employeeId:employee,sessionId:values.chat,title:conversation.title ?? null,
        status:blocked ? 'blocked' : ['running','queued','starting','resuming'].includes(executionStatus) ? 'running' : 'idle',
        executionStatus,provider:settings.chatProvider ?? null,model:settings.chatModel ?? null,
        reasoningEffort:settings.reasoningEffort ?? null,
        messages:conversation.messages.filter(message => ['user','assistant'].includes(message.role) &&
          message.hidden !== true && typeof message.content === 'string' && message.content.trim())
          .map(({role,content,timestamp}) => ({role,content,timestamp}))};
    }
    if (command === 'chats-get') {
      const messages = [];
      const count = Number(values.last ?? 1);
      const cursors = new Set();
      const query = {action:'get',employee_id:target,session_id:argument,include_tool_executions:false,message_limit:50};
      const known = remoteGet ? readKnownEmployees(configPath)[target]?.deviceId : undefined;
      const validDeviceId = typeof known === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(known);
      let remoteDevice = remoteGet ? (validDeviceId ? known : await resolveEmployeeDevice(call,configPath,target)) : undefined;
      let refreshedRemoteDevice = false;
      const ownerHistory = remoteGet && (await control('status')).remoteControlEnabled === false;
      if (ownerHistory && !directory.supportsOwnerChatRead) return forwardRemoteChat();
      let compact = remoteGet || values.check === true;
      // Bound history traversal even when many pages contain no visible assistant reply.
      const signal = AbortSignal.timeout(30000), maxPages = 20;
      const read = args => callInstalledTool(input => request({...input,signal}),employee,
        'CLI chats get','p1_chat',args);
      let detail, pagesRead = 0, truncated = false, truncationReason = null, newestAssistant;
      while (messages.length < count) {
        if (signal.aborted || pagesRead >= maxPages) {
          truncated = true; truncationReason = signal.aborted ? 'deadline' : 'page_limit'; break;
        }
        let page;
        try {
          const result = ownerHistory ? await ownerRead(remoteDevice,'get',query.message_limit,signal,query)
            : compact ? await require('./control.cjs').control(configPath,remoteGet ? 'remote-chat-history' : 'chat-history',{
            includeTodos:includeTodos && pagesRead === 0,
            sessionId:argument,employeeId:target,deviceId:remoteDevice,messageLimit:query.message_limit,
            messageCursor:query.message_cursor,messageOffset:query.message_offset,signal,
          }) : await read(query);
          page = result.conversation;
        }
        catch (error) {
          if (remoteGet && pagesRead === 0 && error.nativeWorkspaceUnavailable) return forwardRemoteChat();
          // Older peers reject unknown query fields. Retry the same read on the
          // same authorized route once, retaining the original deadline.
          if (remoteGet && pagesRead === 0 && includeTodos && !signal.aborted &&
              error.status === 503 && error.reason === 'peer_request_failed') {
            includeTodos = false;
            continue;
          }
          if (remoteGet && pagesRead === 0 && validDeviceId && !refreshedRemoteDevice && error.status === 404) {
            refreshedRemoteDevice = true;
            const liveDevice = await resolveEmployeeDevice(call,configPath,target);
            if (liveDevice !== remoteDevice) { remoteDevice = liveDevice; continue; }
          }
          if (!compact && error.message === 'Native response too large') { compact = true; continue; }
          if (error.message === 'Native response too large' && query.message_limit > 1) {
            query.message_limit = Math.ceil(query.message_limit / 2);
            continue;
          }
          if (!signal.aborted) throw error;
          truncated = true; truncationReason = 'deadline'; break;
        }
        pagesRead++;
        if (page?.id !== argument || !Array.isArray(page.messages)) throw Error('The runtime did not return the selected chat.');
        detail ??= page;
        for (const message of [...page.messages].reverse()) {
          if (message.role === 'assistant' && message.hidden !== true && typeof message.content === 'string' && message.content.trim()) {
            newestAssistant ??= message;
            messages.push({content:message.content,timestamp:message.timestamp});
          }
        }
        const context = page.sessionContext ?? {};
        if (messages.length >= count || !(context.hasOlderMessages ?? page.hasOlderMessages)) break;
        const cursor = context.nextMessageCursor ?? page.nextMessageCursor;
        const offset = context.nextMessageOffset ?? page.nextMessageOffset;
        const marker = cursor ? 'cursor:'+cursor : 'offset:'+offset;
        if ((!cursor && !Number.isSafeInteger(offset)) || cursors.has(marker)) throw Error('The runtime did not advance chat history.');
        cursors.add(marker);
        if (cursor) query.message_cursor = cursor;
        else query.message_offset = offset;
      }
      if (!detail) throw Error('Selected chat history could not be verified before the read deadline.');
      const context = detail?.sessionContext ?? {};
      // Compact history can be a persisted snapshot, including when a large
      // response forced pagination. Confirm terminal state with live metadata.
      let state = detail;
      if (compact && !remoteGet && !signal.aborted &&
          !['running','queued','resuming','starting'].includes(detail.executionStatus ?? context.executionStatus)) {
        const {conversation} = await read({action:'get',employee_id:employee,session_id:argument,
          include_messages:false,include_tool_executions:false,include_full_tool_data:false});
        if (conversation?.id !== argument) throw Error('The runtime did not return the selected chat.');
        state = conversation;
      }
      const {executionStatus,summary} = await chatState(state,employee,remoteGet ? undefined : read,signal);
      // A chat paused on an approval or a question looks stalled from outside; name
      // the waiting item so a supervisor can answer it with `aglit approvals`.
      const paused = state.pausedAction ?? detail.pausedAction;
      const waiting = paused && paused.status === 'pending' && typeof paused.id === 'string' ? {approvalId:paused.id,
        kind:paused.type === 'manual' ? 'question' : 'approval',tool:paused.tool?.name ?? null,
        question:String(paused.tool?.arguments?.x_aglit_ai_approval_request || paused.message || '').slice(0,2000) || null,
        since:paused.createdAt ?? null} : null;
      const failedTurnReason = (summary?.sessionContext ?? state.sessionContext ?? context).providerTurnError;
      const result = {employeeId:target,sessionId:argument,title:detail?.title,
        executionStatus,
        ...(context.usage ? {usage:context.usage} : {}),
        // The newest reply is a model or provider failure note: surface its reason.
        lastError:['provider_error','provider_quota_exceeded'].includes(newestAssistant?.metadata?.providerEventType)
          ? String(newestAssistant.content).split('\n')[0].replace(/[\s\x00-\x1f\x7f-\x9f]+/g,' ').trim().slice(0,400) : failedTurnReason ?? null,
        waiting,todoSummary:context.todoSummary ?? null,messages:messages.slice(0,count),
        history:{truncated,reason:truncationReason,pagesRead,requestedAssistantReplies:count}};
      if (values.check) result.check = require('./chat-check.cjs').inspectChat(result,detail);
      return result;
    }
    if (!sending) {
      const limit = Number(values.limit ?? 20);
      let result;
      if (remoteList) {
        const known = readKnownEmployees(configPath)[target]?.deviceId;
        const device = known || await resolveEmployeeDevice(call,configPath,target);
        try {
          result = await ownerRead(device,'list',limit,AbortSignal.timeout(30000));
        } catch (error) {
          if (error.nativeWorkspaceUnavailable) return forwardRemoteChat();
          if (!known || error.status !== 404) throw error;
          const refreshed = await resolveEmployeeDevice(call,configPath,target);
          if (refreshed === device) throw error;
          result = await ownerRead(refreshed,'list',limit,AbortSignal.timeout(30000));
        }
        if (!Array.isArray(result?.summaries)) throw Error('Invalid employee chat list.');
      } else result = await call('p1_chat',{action:'list',employee_id:employee,limit});
      const summaries = [];
      for (const row of result.summaries ?? []) {
        // Each row carries its own latest error. Never read chats one by one here:
        // that loaded whole histories for one line and crashed Desktop on a 1.2 GB chat.
        const lastError = row.sessionContext?.providerTurnError ?? (row.hasErrors
          ? row.sessionContext?.lastToolError ?? 'Error details unavailable' : null);
        summaries.push({...row,model:row.sessionContext?.providerSettings?.chatModel ?? null,lastError});
      }
      return {...result,summaries};
    }
    let provider = values.provider;
    const model = values.model;
    const reasoningEffort = values['reasoning-effort'];
    const configureChat = provider !== undefined || model !== undefined || reasoningEffort !== undefined;
    let connectionId;
    if (model && (!provider || values.connection || values.account)) {
      const catalog = await require('./model-connections.cjs').listModelConnections(control);
      if (catalog.selection.status === 'discovery-unavailable') throw Error('Cannot verify --model: model discovery is unavailable.');
      let candidates = catalog.connections;
      if (values.connection || values.account) {
        // Resolve on the receiving employee. Never pick a different login just
        // because the requested one is offline or lacks the requested model.
        const name = values.account?.toLowerCase();
        candidates = candidates.filter(row => {
          if (values.connection) return row.id === values.connection;
          const label = row.name?.trim().toLowerCase();
          return label === name || label?.split('@')[0] === name;
        });
        if (candidates.length !== 1 || !candidates[0].available)
          throw Error('Account is unavailable or ambiguous. See aglit models list on the destination.');
        connectionId = candidates[0].id;
        if (!connectionId || /^local:(?:aglit-account-pool$|team-pool:)/.test(connectionId))
          throw Error('Choose an individual account connection.');
      }
      const providers = new Set(candidates.filter(row => row.available)
        .flatMap(row => (row.models ?? []).filter(m => m.id === model && (!provider || provider === m.provider)).map(m => m.provider)));
      if (providers.size !== 1) throw Error('Model is unavailable or ambiguous for this selection. See aglit models list.');
      [provider] = providers;
    }
    const workingDirectory = !values.chat && process.env.AGLIT_CLI_CHAT_LOCAL_ONLY !== '1' ? process.cwd() : undefined;
    const initializeChat = !values.chat && (hints || configureChat || workingDirectory !== undefined || Boolean(values._forwardedSourceSessionId));
    let applySettings = values.chat ? configureChat : reasoningEffort !== undefined || Boolean(connectionId);
    const record=require('./chat-receipts.cjs').record;
    const input=[values.chat||null,message,sourceSessionLabel,values.provider,model,reasoningEffort,workingDirectory,...(hints ? [hints] : []),...(connectionId ? [{connectionId}] : [])];
    const previous=record(configPath,employee,messageId,input);
    if(previous)return previous;
    process.stderr.write('Destination request '+messageId+'\n');
    let chatId = values.chat || messageId;
    if (initializeChat) {
      process.stderr.write('Initializing chat for request '+messageId+'\n');
      const initialized = await request({method:'POST',path:'/chats/init',
        body:{employeeId:employee,focus:false,clientRequestId:messageId,...(hints ? {hints} : {}),...(provider ? {provider} : {}),...(model ? {model} : {}),
          ...(reasoningEffort && !connectionId ? {reasoningEffort} : {}),
          ...(workingDirectory ? {workingDirectory} : {})}});
      // Older runtimes do not confirm the override. Keep their explicit settings
      // write, and always verify separately when a specific account was requested.
      if (!connectionId && reasoningEffort && initialized.reasoningEffort === reasoningEffort &&
          initialized.provider === provider && initialized.model === model) applySettings = false;
      if (hints && JSON.stringify(initialized.hints)!==JSON.stringify(hints))
        throw Error('The destination did not confirm this hint schedule. No message was sent.');
      chatId = id(initialized.sessionId,'initialized chat');
    }
    process.stderr.write('Chat request '+messageId+' for chat '+chatId+'\n');
    let accepted,delivery='accepted';
    let exactConnectionConfirmed = false;
    let providerSettings;
    if (applySettings) {
      let saved = {};
      if (!provider || !model) {
        const {conversation} = await call('p1_chat',{action:'get',employee_id:employee,session_id:chatId,
          include_messages:false,include_tool_executions:false,include_full_tool_data:false});
        if (conversation?.id !== chatId) throw Error('The runtime did not return the selected chat.');
        saved = conversation.sessionContext?.providerSettings ?? {};
      }
      providerSettings = {
        chatProvider:provider ?? saved.chatProvider ?? null,
        chatModel:model ?? (!provider || provider === saved.chatProvider ? saved.chatModel ?? null : null),
        ...(reasoningEffort !== undefined ? {reasoningEffort} : {}),
      };
      if (connectionId) Object.assign(providerSettings, {useModelProxy:true,chatEndpointId:connectionId,requireExactConnection:true});
      const updated = await call('p1_chat',{action:'set_provider_settings',employee_id:employee,session_id:chatId,
        provider_settings:providerSettings},40);
      if (connectionId) {
        const applied = updated._meta?.providerSettings ?? updated.providerSettings;
        if (applied?.chatEndpointId !== connectionId || applied.useModelProxy !== true ||
            applied.chatModel !== model || applied.chatProvider !== provider)
          throw Error('Destination did not confirm the requested account and model. No message was sent.');
        exactConnectionConfirmed = applied.requireExactConnection === true;
        if (!exactConnectionConfirmed)
          process.stderr.write('This runtime saved the selected connection but may rotate accounts if it becomes unavailable.\n');
      }
    }
    // A newly initialized session has settings but no history yet. Its first
    // message must use the same queue even after setting reasoning effort.
    if (initializeChat || (values.chat && (!applySettings || values._forwardedSourceSessionId))) {
      const reply = await request({method:'POST',path:'/chats/'+chatId+'/pending-message',
        body:{employeeId:employee,clientMessageId:messageId,message,...(sourceSessionLabel ? {sourceSessionId:sourceSessionLabel} : {})}});
      if(reply.receipt && (reply.receipt.requestId!==messageId||reply.receipt.sessionId!==chatId||reply.receipt.employeeId!==employee))
        throw Error('Chat acceptance receipt does not match the request');
      if (reply.success && reply.queued) {
        accepted = reply.sessionId;
        delivery = reply.savedForFirstRun===true?'saved for the first run':reply.resumed===true?'resumed':'queued';
      }
    } else {
      const destination = values.chat || initializeChat ? {session_id:chatId} : {
        create_session_id:chatId,model_connection_source:'device',
        ...(providerSettings?.chatProvider ? {provider:providerSettings.chatProvider} : {}),
        ...(providerSettings?.chatModel ? {chat_model:providerSettings.chatModel} : {}),
        ...(reasoningEffort ? {reasoning_effort:reasoningEffort} : {}),
      };
      const result = await call('p1_chat',{action:'send_message',employee_id:employee,...destination,
        message,client_message_id:messageId,completion_mode:'queued',focus:false},45);
      accepted = result.sessionId ?? result._meta?.sessionId;
    }
    if (accepted !== chatId) throw Error('The runtime did not confirm the selected chat. Inspect the chat before retrying.');
    return record(configPath,employee,messageId,input,{employeeId:employee,sessionId:chatId,requestId:messageId,queued:true,
      delivery,requestedModel:model,requestedProvider:provider,...(connectionId ? {connectionId,exactConnectionConfirmed} : {})});
  }

  if(command==='tasks-queue'){
    const batch=id(values.name,'batch');
    const op=values.status||'page';
    const amend=op==='amend-first';
    let brief;
    const transfer=amend||op==='lend-first'||op==='restore-first';
    const first=transfer||op==='reserve-first'||op==='release-first';
    let original;
    if(transfer){
      if(!values.file || values.file==='-') throw Error('Use --file with the original reservation identifiers.');
      original=JSON.parse(textFile(values.file,amend?64000:4096));
      if(amend){
        brief=original?.brief;
        if(typeof brief!=='string'||!brief.trim()||brief.length>12000)throw Error('Replacement brief required');
        delete original.brief;
      }
      if(!original||Object.keys(original).sort().join(',')!=='revision,run,task'||
          !uuid.test(original.task)||!uuid.test(original.run)||original.task===values.task||
          original.run===values.run||!Number.isSafeInteger(original.revision)||original.revision<1)
        throw Error('Specify a distinct original task, run and numeric revision.');
    }
    const team=values['team-concurrency-id'], personal=values['employee-concurrency-id'], revision=values['expected-updated-at'];
    if(!first && [team,personal,revision].some(v=>v!==undefined))throw Error('First admission options require reserve-first or release-first.');
    if(first){
      id(team,'team group');id(personal,'employee group');
      if(values.chat!=='task-'+values.task+'-'+values.run || !/^[1-9][0-9]*$/.test(revision)||!Number.isSafeInteger(Number(revision)))
        throw Error('Provide the generated chat ID and original updated_at in milliseconds.');
    }
    const isolation=first||op==='isolate'||op==='unisolate';
    const identifiers=[values.task,values.run,values.chat];
    if(isolation){
      if(!sessionId||!identifiers.slice(0,2).every(value=>uuid.test(value))||!values.chat||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(values.chat)||(values.file&&!transfer)||values.cursor||values.search)
        throw Error('Specify --source-session, --task, --run and --chat with the original identifiers only.');
      await ensureSourceSession('Queue source');
      const result=await call('p1_employee',{action:'task_queue',batch,op,task:values.task,run:values.run,chat:values.chat,
        ...(transfer?{original}:{}),...(amend?{brief}:{}),...(first?{team_group:team,employee_group:personal,expected_updated_at:Number(revision)}:{})},45);
      if(!result?.success||result.action!=='task_queue'||result.batch!==batch||result.task!==values.task||
          result.run!==values.run||result.chat!==values.chat||result.isolated!==(transfer||op==='isolate'||op==='reserve-first')||
          (transfer&&(result.original_run!==original.run||result.mode!==(amend?'amended':op==='lend-first'?'lent':'restored')))||
          (amend&&(!Number.isSafeInteger(result.updated_at)||result.updated_at<=Number(revision)))||
          (first&&(result.owner!==employee||result.team_group!==team||result.employee_group!==personal||
            result.expected_updated_at!==Number(revision))))
        throw Error('Unconfirmed isolation. Keep team capacity at zero and inspect the original batch.');
      return result;
    }
    if(identifiers.some(value=>value!==undefined))throw Error('Task, run and chat require isolate or unisolate.');
    if(op==='workflow'||op==='workflow-import'){
      if(!values.file||values.cursor||values.search||sessionId)
        throw Error('Use --name WORKFLOW --file COORDINATOR.json without a session or page filters.');
      const path=require('node:path');
      const {plan,receipts}=JSON.parse(textFile(values.file,4000000));
      if(plan?.name!==batch)throw Error('Workflow name must match the coordinator file.');
      const workflow=require('./task-workflow.cjs');
      workflow.validate(plan);
      const root=path.join(path.dirname(path.dirname(configPath)),'task-workflows',employee,plan.project,plan.name);
      const state=workflow.tick(root,plan,receipts);
      if(op==='workflow')return state;
      // Use the ordinary paused import path. Never start queues on a receipt.
      const imported=[];
      for(const item of state.batches){
        const send=async fields=>{
          const result=await call('p1_employee',{action:'task_queue',batch:item.batch,...fields},45);
          if(result?.action!=='task_queue'||result.batch!==item.batch||!result.success)
            throw Error('Unconfirmed workflow import '+item.batch);
          return result;
        };
        const receipt=await require('./queue-import.cjs').importQueue([Buffer.from(item.manifest)],send);
        imported.push({batch:item.batch,step:item.step,mode:receipt.mode});
      }
      return {active:state.active,accepted:state.accepted,done:state.done,imported};
    }
    if(!['page','pause','start','once','import'].includes(op)||Boolean(values.file)!==(op==='import'))
      throw Error('Use --status import --file MANIFEST.ndjson, once, start, pause or page.');
    if(op==='start'||op==='once'){
      if(!sessionId)throw Error('Specify --source-session for the original project chat');
      await ensureSourceSession('Queue source');
    }
    const send=async fields=>{
      const result=await call('p1_employee',{action:'task_queue',batch,...fields},45);
      if(result?.action!=='task_queue'||result.batch!==batch||!result.success)throw Error('Unconfirmed queue operation');
      return result;
    };
    if(op==='import'){
      const fs=require('node:fs');
      if(!fs.lstatSync(values.file).isFile())throw Error('Use a regular NDJSON file');
      return require('./queue-import.cjs').importQueue(fs.createReadStream(values.file),send);
    }
    return send({op,...(values.cursor?{cursor:Number(values.cursor)}:{}),...(values.search?{filter:values.search}:{})});
  }
  if (command === 'tasks-place') {
    const plan = JSON.parse(textFile(values.file,32000));
    const hints = assignmentHints(values,plan.hints);
    const onComplete = completionTask(values,plan.onComplete);
    return require('./task-placement.cjs').place({
      plan,call,control,employee,configPath,start:values.status==='active',
      submit:async (selected,args)=>{
        if (hints) args.hints = hints;
        if (onComplete) args.onComplete = onComplete;
        if (selected===employee) {
          if (sessionId) await ensureSourceSession('CLI task placement');
          return call('p1_task',args,45);
        }
        await ensureSourceSession('CLI task placement');
        return call('p1_employee',{...args,employee_id:selected,delegation_message:args.description},60);
      }
    });
  }
  if (command === 'tasks-create') {
    const description = await readMessage(values);
    const hints = assignmentHints(values);
    const onComplete = completionTask(values);
    const args = {action:'create',...values.templateOptions,name:values.name,description,status:values.status || 'draft',
      ...(onComplete ? {onComplete} : {}),
      ...(hints ? {hints} : {}), ...concurrencyFields(values)};
    const automatic = values.employee === undefined || values.employee === 'any';
    const selected = automatic ? id(await require('./task-placement.cjs').chooseTaskOwner(call,args),'employee') : target;
    const placement = {selected,assignment:automatic ? 'any' : 'pinned'};
    if (values['dry-run']) return {...placement,dryRun:true};
    if (sessionId || selected !== employee) await ensureSourceSession('CLI task creation');
    try {
      const result = selected === employee ? await call('p1_task',args,45)
        : await call('p1_employee',{...args,employee_id:selected,delegation_message:description},60);
      return {...result,...placement};
    } catch (error) {
      throw Error('Check tasks list --employee '+selected+' before retrying. '+error.message);
    }
  }
  if (command === 'devices-list') return call('p1_employee', {action:'list_devices',employee_id:target});
  if (command === 'employees-list') {
    const roster=await call('p1_employee',{action:'list',...(values.capacity ? {include_capacity:true} : {})});
    return values.capacity ? {...roster,workers:require('./task-placement.cjs').workers(roster)} : roster;
  }
  if (command === 'devices-health') return call('p1_employee', { action: 'fleet_health' }, 0);
  if(['pipelines-candidates','pipelines-deploy','pipelines-promote','pipelines-cancel','pipelines-retry','pipelines-hotfix'].includes(command)){
    // Each computer keeps its own catalog. One that no longer runs a pipeline (its
    // repository is held, e.g. after the controller moved to Mike) still shows that
    // pipeline's old records, so an exact run read or a promotion failed there
    // (Agle, 2026-12-21). Run the same command on the computer that does run it.
    const forwarded=await forwardHeldPipelineCommand();
    if(forwarded)return forwarded;
  }
  if(command==='pipelines-cancel'||command==='pipelines-retry'){
    // A step is addressed by stage plus candidate: --source FULL_COMMIT (or --run RUN_ID).
    // Without either, the active run is used. The device rechecks the exact attempt.
    const selected=await call('p1_pipeline',{action:'get',pipelineId:argument});
    const pipeline=selected.pipeline||selected;
    const fits=run=>run&&(values.run===undefined||run.id===values.run)&&(values.source===undefined||run.sourceCommit===values.source);
    let run=pipeline.currentRun;
    if(values.run===undefined&&values.source===undefined&&(!run||pipeline.activeRunId!==run.id))throw Error('No active Pipeline run; pass --source FULL_COMMIT or --run RUN_ID.');
    if(!fits(run)){
      const page=await call('p1_pipeline',{action:'list_runs',pipelineId:argument});
      const runs=Array.isArray(page)?page:page.runs||page.items||[];
      run=runs.find(fits);
      // list_runs is one recent page; an exact --run older than it is read directly.
      if(!run&&values.run!==undefined){const read=await call('p1_pipeline',{action:'get_run',pipelineId:argument,runId:values.run});run=read.run||read;}
      if(run&&!Array.isArray(run.commands)){const read=await call('p1_pipeline',{action:'get_run',pipelineId:argument,runId:run.id});run=read.run||read;}
    }
    if(!fits(run))throw Error('No Pipeline run for that candidate. Check pipelines candidates, or pass --run RUN_ID.');
    if (sessionId) await ensureSourceSession(command==='pipelines-cancel'?'CLI Pipeline cancel':'CLI Pipeline retry');
    if(command==='pipelines-cancel'&&values.to===undefined){
      process.stderr.write('Cancel run '+run.id+' ('+String(run.sourceCommit).slice(0,12)+')\n');
      const result=await call('p1_pipeline',{action:'cancel_run',pipelineId:argument,runId:run.id},40);
      return {pipeline_id:argument,run_id:run.id,source_commit:run.sourceCommit,result};
    }
    const steps=(run.commands||[]).filter(item=>item.key===values.to||item.id===values.to||String(item.key).endsWith('/'+values.to));
    if(steps.length!==1)throw Error(steps.length?'Stage '+values.to+' is ambiguous; use branch/stage: '+steps.map(item=>item.key).join(', ')+'.'
      :'Stage '+values.to+' is not in run '+run.id+'. Stages: '+(run.commands||[]).map(item=>item.key).join(', ')+'.');
    const step=steps[0],attempt=step.attempts?.at(-1)?.id;
    if(command==='pipelines-cancel'){
      process.stderr.write('Cancel '+step.key+' in run '+run.id+' ('+String(run.sourceCommit).slice(0,12)+')\n');
      const result=await call('p1_pipeline',{action:'cancel_command',pipelineId:argument,runId:run.id,commandId:step.id,expectedAttemptId:attempt??null},40);
      return {pipeline_id:argument,run_id:run.id,source_commit:run.sourceCommit,stage:step.key,attempt_id:attempt??null,result};
    }
    if(!attempt)throw Error('Stage '+step.key+' has not run yet; nothing to retry.');
    process.stderr.write('Retry '+step.key+' in run '+run.id+' ('+String(run.sourceCommit).slice(0,12)+')\n');
    const result=await call('p1_pipeline',{action:'retry_command',pipelineId:argument,runId:run.id,commandId:step.id,attemptId:attempt,
      ...(pipeline.activeRunId?{expectedCurrentRunId:pipeline.activeRunId}:{})},40);
    return {pipeline_id:argument,run_id:run.id,source_commit:run.sourceCommit,stage:step.key,attempt_id:attempt,result};
  }
  if(command==='pipelines-candidates'){
    const selected=await call('p1_pipeline',{action:'get',pipelineId:argument});
    const pipeline=selected.pipeline||selected,stages=pipeline.stageCandidates||{};
    return {pipeline_id:argument,stages:Object.fromEntries(Object.entries(stages).filter(([stage])=>values.to===undefined||stage===values.to)
      .map(([stage,list])=>[stage,{deployed:pipeline.stageDeployed?.[stage]||null,candidates:list}]))};
  }
  if(command==='pipelines-deploy'||command==='pipelines-promote'&&(values.bypass||values.rebuild||values.source!==undefined&&values.run===undefined)){
    // Deploy or redeploy one stage's candidate (or bypass the workflow for a commit).
    const selected=await call('p1_pipeline',{action:'get',pipelineId:argument});
    const pipeline=selected.pipeline||selected,requestId=values['request-id']||require('node:crypto').randomUUID();
    const candidates=pipeline.stageCandidates?.[values.to]||[];
    const sourceCommit=values.source||candidates[0]?.sourceCommit;
    if(!sourceCommit)throw Error('No candidate for '+values.to+'; pass --source FULL_COMMIT.');
    if(!values.bypass&&!candidates.some(item=>item.sourceCommit===sourceCommit))throw Error('Commit is not a candidate for '+values.to+'. Use --bypass --reason TEXT to deploy it anyway.');
    if (sessionId) await ensureSourceSession('CLI Pipeline deploy');
    process.stderr.write('Deploy '+requestId+' of '+sourceCommit.slice(0,12)+' to '+values.to+(values.bypass?' (bypass)':'')+'\n');
    const result=await call('p1_pipeline',{action:'deploy',pipelineId:argument,stage:values.to,sourceCommit,expectedRevision:pipeline.gateRevision??0,requestId,
      ...(values.bypass?{bypass:true,reason:values.reason}:{}),...(values.rebuild?{rebuild:true}:{}),
      x_aglit_ai_approval_request:values.bypass?'Bypass the workflow and deploy this commit to the selected stage?':'Deploy this candidate to the selected stage?'},85);
    return {request_id:requestId,pipeline_id:argument,stage:values.to,source_commit:sourceCommit,result};
  }
  if(command==='pipelines-hotfix'){
    // Ship one commit Dev verified straight to Production (G1, Allen 2026-12-17):
    // each lane builds the production identity, deploys Production and publishes
    // its CLI, ahead of that commit's Staging. Starting it is the Production
    // approval, so only a person runs this. The controller refuses a commit that
    // is not on the tracked branch (master). One run per lane, so lanes stay independent.
    const read=async()=>{const selected=await call('p1_pipeline',{action:'get',pipelineId:argument});return selected.pipeline||selected;};
    let pipeline=await read();
    const nodes=Array.isArray(pipeline.currentRun?.nodes)?pipeline.currentRun.nodes:[];
    const stages=nodes.filter(node=>node.manualApproval===true&&!node.workflow&&(values.to===undefined||node.key===values.to||node.branch===values.to||String(node.key).endsWith('/'+values.to)));
    if(!stages.length)throw Error(values.to===undefined?'This pipeline has no manual-approval stage to hotfix.':'No manual-approval stage matches '+values.to+'. Stages: '+nodes.filter(node=>node.manualApproval===true).map(node=>node.key).join(', ')+'.');
    if (sessionId) await ensureSourceSession('CLI Pipeline hotfix');
    const results=[];
    for(const stage of stages){
      if(results.length)pipeline=await read();
      const requestId=require('node:crypto').randomUUID();
      process.stderr.write('Hotfix '+requestId+' of '+values.source.slice(0,12)+' to '+stage.key+'\n');
      try{
        const result=await call('p1_pipeline',{action:'deploy',pipelineId:argument,stage:stage.key,sourceCommit:values.source,expectedRevision:pipeline.gateRevision??0,requestId,hotfix:true,
          ...(values.reason!==undefined?{reason:values.reason}:{}),
          x_aglit_ai_approval_request:'Ship this commit straight to '+stage.key+' (hotfix)? This approves its Production release.'},85);
        // The controller appends each new deployment run last.
        const run=(result?.deploymentRunIds||[]).at(-1);
        results.push({stage:stage.key,request_id:requestId,status:'started',...(run?{run_id:run}:{})});
      }catch(error){
        results.push({stage:stage.key,request_id:requestId,status:'refused',error:String(error?.message||error).slice(0,500)});
        // The commit is the same for every lane: stop when it is not on master.
        if(/^Commit is not on /.test(String(error?.message)))break;
      }
    }
    return {pipeline_id:argument,source_commit:values.source,hotfix:results};
  }
  if(command==='pipelines-promote'){
    const selected=await call('p1_pipeline',{action:'get',pipelineId:argument});
    const pipeline=selected.pipeline||selected;
    // A run parked at its gate stays approvable while newer commits build, so --run may name
    // any open run; the controller still checks that it is open and eligible.
    const named=values.run!==undefined&&values.run!==pipeline.currentRun?.id
      ? await call('p1_pipeline',{action:'get_run',pipelineId:argument,runId:values.run}) : null;
    const run=named?(named.run||named):pipeline.currentRun;
    if(!run||!named&&pipeline.activeRunId!==run.id)throw Error('No active Pipeline candidate to promote.');
    if(values.run!==undefined&&values.run!==run.id||values.source!==undefined&&values.source!==run.sourceCommit)
      throw Error('Pipeline candidate changed; refresh before promoting.');
    const requestId=values['request-id']||require('node:crypto').randomUUID();
    const retained=run.promotionReceipts?.find(item=>item.requestId===requestId);
    const expectedRevision=retained?.binding?.expectedRevision??pipeline.gateRevision??0;
    if (sessionId) await ensureSourceSession('CLI Pipeline promotion');
    process.stderr.write('One-time promotion '+requestId+' for run '+run.id+' to '+values.to+'\n');
    const result=await call('p1_pipeline',{action:'promote',pipeline_id:argument,run_id:run.id,source_commit:run.sourceCommit,
      environment:values.to,expected_revision:expectedRevision,request_id:requestId,
      x_aglit_ai_approval_request:'Promote this run to the selected stage?'},85);
    return {request_id:requestId,pipeline_id:argument,run_id:run.id,source_commit:run.sourceCommit,result};
  }
  if (command.startsWith('approvals-')) {
    // Agents may answer other chats' approvals and questions (Allen, 2026-11-23).
    // The tool still refuses an agent approving its own chat.
    if (command === 'approvals-list') return call('p1_approvals',{action:'list',sessionId:values.chat});
    const action = command.slice('approvals-'.length);
    process.stderr.write((action === 'approve' ? 'Approve ' : 'Reject ')+argument+' in chat '+values.chat+'\n');
    return call('p1_approvals',{action,sessionId:values.chat,toolExecutionId:argument,
      ...(values.reason !== undefined ? {reason:values.reason} : {}),
      ...(values.choice !== undefined ? {manualActionId:values.choice} : {})},20);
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
  if (command === 'tasks-park' || command === 'tasks-cancel') {
    const park=command==='tasks-park', local=target===employee;
    const desired=park?'draft':'cancelled', groups=concurrencyFields(values);
    async function inspect(search) {
      const page=await call('p1_employee',{action:'list_tasks',employee_id:target,search,limit:2,...groups});
      const row=page.tasks?.[0];
      if (page.partial || page.has_more || page.tasks?.length!==1 ||
          row.employee_id!==target || row.kind!=='task' || !uuid.test(row.task_id) ||
          (row.task_id!==search && row.ticket_id?.toUpperCase()!==search.toUpperCase()) ||
          (groups.teamConcurrencyId && groups.teamConcurrencyId!==row.teamConcurrencyId))
        throw Error('Exact task and owner could not be verified.');
      return row;
    }
    const row=await inspect(argument);
    const summary={taskId:row.task_id,ticket:row.ticket_id,employee:target,status:row.status,runState:row.run_state};
    const idleWait=t=>t.status==='active' && t.run_is_active===false &&
      t.run_availability==='available' && ['paused','waiting'].includes(t.run_state) &&
      t.run_reason?.startsWith('Waiting for concurrency capacity');
    const settled=t=>t.run_is_active===false && (['succeeded','cancelled','failed'].includes(t.run_state) ||
      (t.run_id==null && t.run_state==null));
    if (row.status===desired) {
      if (!park && !settled(row)) throw Error('Task is closed but run termination is unconfirmed. Check the original owner.');
      return {...summary,unchanged:true};
    }
    if (park && !idleWait(row)) throw Error('Backlog parking requires a confirmed idle capacity wait.');
    if (!park && !['draft','paused','active'].includes(row.status))
      throw Error('Preserve review and terminal tasks. Nothing cancelled.');
    if (values['dry-run']) return {...summary,dryRun:true,proposed:desired};
    if (!local) await ensureSourceSession(park?'CLI park waiting tasks':'CLI cancel task');
    const before=await inspect(row.task_id);
    if (before.status!==row.status || before.device_id!==row.device_id || before.run_id!==row.run_id ||
        before.run_state!==row.run_state || (park && !idleWait(before)))
      throw Error('Task or run changed. No mutation sent.');
    const args={taskId:row.task_id,...(!local?{employee_id:target}:{}),
      ...(park?{action:'update',status:'draft'}:{action:'cancel',reason:values.reason.trim()})};
    // One mutation only. Lost acknowledgements are reconciled on the same owner.
    let ack;
    try { ack=await call(local?'p1_task':'p1_employee',args,60); }
    catch (error) {
      const after=await inspect(row.task_id).catch(()=>null);
      if (after?.status!==desired || after.device_id!==row.device_id ||
          (park ? after.run_is_active!==false : !settled(after)))
        throw Error('Outcome unconfirmed. Check '+row.task_id+' on its owner before retrying. '+error.message);
      return {...summary,status:desired,runState:after.run_state,reconciled:true,source_session_id:sessionId};
    }
    const after=await inspect(row.task_id);
    if (ack?.closedOnThisComputerOnly || after.device_id!==row.device_id || after.status!==desired ||
        (park ? after.run_is_active!==false : !settled(after)))
      throw Error('Change not confirmed by the execution owner. Check '+row.task_id+' before retrying.');
    return {...summary,status:desired,runState:after.run_state,source_session_id:sessionId};
  }
  if (command === 'tasks-pause') {
    const local = target === employee;
    const found = local ? await call('p1_task',{action:'get',taskId:argument})
      : await call('p1_employee',{action:'list_tasks',employee_id:target,search:argument,read_task:true});
    const task = local ? found.task : !found.partial && found.tasks?.length===1 && found.tasks[0].task_details;
    if (!task?.id || (argument!==task.id && argument.toUpperCase()!==task.ticketId?.toUpperCase()))
      throw Error('An exact task and available owner are required. Nothing paused.');
    if (task.status==='paused') return {taskId:task.id,status:'paused',unchanged:true};
    if (task.status!=='active') throw Error('Only an active task can be paused.');
    if (!local) await ensureSourceSession('CLI pause one task');
    const updated = await call(local?'p1_task':'p1_employee',{action:'update',taskId:task.id,
      ...(!local?{employee_id:target}:{}),status:'paused'},60);
    if (updated.task?.status!=='paused' || updated.task.id!==task.id)
      throw Error('Pause unconfirmed. Read the task on the original owner before retrying.');
    return {taskId:task.id,status:'paused'};
  }
  if (command === 'tasks-assign') {
    const args = {action:'update',taskId:argument,...concurrencyFields(values),
      ...(values['clear-team-concurrency'] ? {teamConcurrencyId:null} : {}),
      ...(values['clear-employee-concurrency'] ? {employeeConcurrencyId:null} : {})};
    if (target === employee) return call('p1_task',args,45);
    await ensureSourceSession('CLI task concurrency assignment');
    return call('p1_employee',{...args,employee_id:target},60);
  }
  if (command === 'tasks-groups') {
    const id = values['team-concurrency-id'] || values['employee-concurrency-id'];
    const limit = values['team-max-concurrency'] ?? values['employee-max-concurrency'];
    if (limit !== undefined) return call('p1_employee',{action:'resize_group',id,
      ...(values.employee ? {owner:values.employee} : {}),...(limit === 'unlimited' ? {} : {limit:Number(limit)}),...(Number(limit) === 0 ? {zero_is_paused:true} : {})});
    if (id) {
      let cursor, group;
      do {
        const page = await call('p1_employee',{action:'list_tasks',groups_only:true,...(cursor ? {cursor} : {})});
        if (!Array.isArray(page.groups)) throw Error('Update Aglit to list groups.');
        group = page.groups.find(row => row.id === id && row.employeeId === values.employee);
        cursor = page.next_cursor;
      } while (!group && cursor);
      if (!group) throw Error('Group not found.');
      let queued = 0, partial = false;
      cursor = undefined;
      do {
        // Slot usage came from the team ledger. A changing roster invalidates
        // the queue cursor only. Never restart it and count a page twice.
        const page = await call('p1_employee',{action:'list_tasks',...concurrencyFields(values),limit:100,
          ...(values.employee ? {employee_id:values.employee} : {}),...(cursor ? {cursor} : {})}).catch(error => {
          if (!cursor || !/Private device inventory changed; restart discovery/.test(error.message)) throw error;
          return null;
        });
        if (!page) return {groups:[{...group,queued:null}],partial:true,
          advisory:'Device inventory changed during queue discovery. Queue depth is unknown.'};
        queued += page.tasks.filter(row => row.status === 'active' && row.run_state === 'paused' && row.run_reason?.startsWith('Waiting for concurrency capacity')).length;
        partial ||= Boolean(page.partial || page.has_more && !page.next_cursor);
        cursor = page.next_cursor;
      } while (cursor);
      return {groups:[{...group,queued}],partial};
    }
    const result = await call('p1_employee',{action:'list_tasks',groups_only:true,...(values.cursor ? {cursor:values.cursor} : {})});
    if (!Array.isArray(result.groups)) throw Error('Update Aglit to list task concurrency groups.');
    return result;
  }
  if (command === 'tasks-swarm') return require('./swarm-report.cjs').report(call,values,concurrencyFields(values));
  if (['tasks-get','tasks-list'].includes(command)) {
    if (command === 'tasks-get') {
      const found = target === employee ? await call('p1_task',{action:'get',taskId:argument})
        : await call('p1_employee',{action:'list_tasks',employee_id:target,search:argument,read_task:true});
      const result = found.tasks?.length === 1 ? {...found,task:found.tasks[0].task_details || found.tasks[0]} : found;
      if (!values.capacity || !result.task) return result;
      const task = {...found.tasks?.[0],...result.task};
      const groups = [];
      let cursor;
      if (task.teamConcurrencyId || task.employeeConcurrencyId) do {
        const page = await call('p1_employee',{action:'list_tasks',groups_only:true,...(cursor ? {cursor} : {})});
        if (!Array.isArray(page.groups)) throw Error('Update Aglit to inspect capacity.');
        groups.push(...page.groups.filter(g => g.employeeId ?
          g.employeeId === (task.concurrencyEmployeeId || target) && g.id === task.employeeConcurrencyId : g.id === task.teamConcurrencyId));
        cursor=page.next_cursor;
      } while (cursor);
      const unknown = groups.length < Number(Boolean(task.teamConcurrencyId))+Number(Boolean(task.employeeConcurrencyId));
      const effective = Math.min(...groups.map(g=>g.limit ?? Infinity));
      return {...result,capacity:{groups,effective:unknown?'unknown':Number.isFinite(effective)?effective:'unlimited',
        reason:task.status==='draft'?'In Backlog':task.status==='paused'?'Task paused':
          task.run_reason || task.latestRunExecution?.reason || task.waitingReason}};
    }
    const filters = Object.fromEntries(['search','status','cursor'].filter(key => values[key] !== undefined).map(key => [key,values[key]]));
    if (values.limit !== undefined) filters.limit = Number(values.limit);
    const groups = concurrencyFields(values);
    if (groups.teamConcurrencyId || groups.employeeConcurrencyId) {
      const result = await call('p1_employee',{action:'list_tasks',...(values.employee ? {employee_id:values.employee} : {}),...groups,...filters});
      // Old receivers reject group fields. Reconcile only a small, complete status
      // snapshot. Summary rows on old builds can omit membership, so verify each
      // record on its original device and check the snapshot again before use.
      if (!filters.status || filters.cursor || result.has_more !== false || !result.partial ||
          !result.unavailable_owners?.length || !Array.isArray(result.tasks)) return result;
      const matches = [...result.tasks], missing = [], verified = [];
      for (const owner of result.unavailable_owners) {
        const key = owner.employee_id;
        if (!uuid.test(key) || !owner.device_id || (values.employee && key !== target) ||
            !/(teamConcurrencyId|employeeConcurrencyId) is not allowed/i.test(owner.advisory) ||
            matches.some(row=>row.employee_id===key)) {
          missing.push(owner);
          continue;
        }
        try {
          const read = async extra => {
            const page = await call('p1_employee',{action:'list_tasks',employee_id:key,status:filters.status,
              ...(filters.search ? {search:filters.search} : {}),limit:11,...extra});
            if (page.partial!==false || page.has_more!==false || page.unavailable_owners?.length ||
                !Array.isArray(page.tasks) || page.tasks.length>10 || page.tasks.some(row =>
                  row.device_id!==owner.device_id || row.employee_id!==key || !row.status ||
                  !uuid.test(row.task_id) || !row.updated_at)) throw Error('Incomplete owner snapshot');
            return page;
          };
          const first = await read({}), rows = [];
          for (const row of first.tasks) {
            if (row.status!==filters.status) continue;
            const detail = await read({search:row.task_id,read_task:true,limit:2});
            const task = detail.tasks[0]?.task_details ?? detail.task;
            if (detail.tasks.length!==1 || detail.tasks[0].task_id!==row.task_id || task?.id!==row.task_id ||
                task.status!==row.status || Date.parse(task.updatedAt)!==row.updated_at)
              throw Error('Task changed while checking membership');
            if ((!groups.teamConcurrencyId || task.teamConcurrencyId===groups.teamConcurrencyId) &&
                (!groups.employeeConcurrencyId || task.employeeConcurrencyId===groups.employeeConcurrencyId))
              rows.push({...row,teamConcurrencyId:task.teamConcurrencyId,employeeConcurrencyId:task.employeeConcurrencyId});
          }
          const signature = page => JSON.stringify(page.tasks.map(t=>[t.task_id,t.status,t.updated_at,t.run_id,t.run_state,t.run_is_active]));
          if (signature(first)!==signature(await read({})) || matches.length+rows.length>(filters.limit??50))
            throw Error('Changed or oversized inventory');
          matches.push(...rows);
          verified.push({employee_id:key,device_id:owner.device_id,checked:first.tasks.filter(t=>t.status===filters.status).length});
        } catch (error) { missing.push({...owner,compatibility_error:error.message.slice(0,160)}); }
      }
      return {...result,tasks:matches.sort((a,b)=>a.employee_id.localeCompare(b.employee_id)),
        unavailable_owners:missing,partial:missing.length>0,compatibility_reads:verified};
    }
    return values.employee && values.employee !== employee
      ? call('p1_employee',{action:'list_tasks',employee_id:values.employee,...filters})
      : call('p1_task',{action:'list',summary_only:true,...filters});
  }
  if (['messages-send','tasks-send'].includes(command)) {
    const message = await readMessage(values);
    const task = command === 'tasks-send' ? argument : values.task;
    const local = target === employee;
    if (sessionId) await ensureSourceSession('CLI task follow-up');
    // A UUID is already exact. Continue checks ownership and the chat binding on the
    // receiver. Avoid a separate roster, search and detail read before that signed call.
    if (!uuid.test(task)) {
      if (local) await call('p1_task',{action:'get',taskId:task});
      else {
        const selected = await call('p1_employee',{action:'list_tasks',employee_id:target,search:task,read_task:true});
        if (selected.partial || selected.unavailable_owners?.length) {
          const timeout = selected.unavailable_owners?.some(owner => /timeout|timed out/i.test(owner.advisory));
          throw Error('Destination task lookup '+(timeout ? 'timed out' : 'was incomplete')+'; no message sent.');
        }
        if (selected.tasks?.length !== 1) throw Error('Destination task is unavailable or ambiguous; no message sent.');
      }
    }
    if (!sessionId) await ensureSourceSession('CLI task follow-up');
    const result = await call(local ? 'p1_task' : 'p1_employee',{action:'continue',...(local ? {} : {employee_id:target}),
      task_id:task,objective:message,send_follow_up:true,focus:false},60);
    return {source_session_id:sessionId,queued:result.decision === 'continued' && result.followUpQueued === true,result};
  }
  throw Error('Unknown management command.');
}
function launcherName() {
  const {name} = require('./environment.cjs').current();
  return name === 'production' ? 'aglit' : 'aglit-'+name;
}
function format(command,value) {
  if (command.startsWith('passwords-')) return require('./passwords.cjs').formatPasswords(command,value);
  const clean = input => String(input ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g,' ');
  const unavailable = value.unavailable_devices || value.unavailable_owners || [];
  const notes = [value.partial ? 'Partial results; some devices are unavailable.' : '',
    ...unavailable.map(item => 'Unavailable: '+clean(item.employee_name || item.device_name || item.employee_id || item.device_id)+' — '+clean(item.advisory)),
    value.nextCursor || value.next_cursor ? 'Next cursor: '+clean(value.nextCursor || value.next_cursor) : ''].filter(Boolean);
  let lines;
  if (command === 'teams-check') lines = [
    'Device: '+clean(value.deviceId), 'Assigned team: '+clean(value.teamName)+' ('+clean(value.teamId)+')',
    'Managing computer: '+(value.manager ? 'yes' : 'no'), 'Local registration: '+clean(value.registeredTeamId || (value.personal ? 'personal default' : 'missing')),
    'Native roster: '+clean(value.roster), value.verified ? 'Team verified.' : 'Unverified. '+clean(value.next)];
  else if (command.startsWith('access-')) lines = ['Remote Control: '+(value.enabled ? 'enabled' : 'disabled')+(value.enabled ? value.connected ? ' (connected)' : ' (connecting)' : ''),
    value.name ? 'Computer: '+clean(value.name) : '', 'Device: '+clean(value.deviceId || 'unregistered'),
    value.teamId ? 'Registered team: '+clean(value.teamId) : ''].filter(Boolean);
  else if (command === 'tasks-queue') lines=[JSON.stringify(value,null,2)];
  else if (command === 'tasks-place') lines = [value.decision,value.selected || value.owner || '',value.task || ''].filter(Boolean);
  else if (command === 'employees-list' && value.workers) {
    lines=['EMPLOYEE ID\tNAME\tCPU %\tMEMORY %\tACTIVE\tQUEUED\tLOAD',...value.workers.map(row=>{
      const c=row.capacity,d=c?.device;
      return [row.employee_id,row.name,d?.cpu_percent,d?.memory_percent,c?.active_count,c?.queued_count,
        d?.load_status || c?.status].map(item=>clean(item ?? '-')).join('\t');
    })];
  }
  else if (command === 'employees-list') {
    const rows = [value.self,...(value.teammates || []),...(value.employees || [])].filter(Boolean);
    const seen = new Set();
    lines = ['EMPLOYEE ID\tNAME\tDEVICE',...rows.filter(row => !seen.has(row.employee_id) && seen.add(row.employee_id))
      .map(row => [row.employee_id,row.name,row.device_id || 'unassigned'].map(clean).join('\t'))];
  } else if (command === 'devices-list') {
    const rows = value.devices ?? (value.employees ?? []).flatMap(employee =>
      employee.devices.map(device => ({device_id:device.deviceId, employee_id:employee.employee_id, name:device.displayName,
        ...(device.deviceId === employee.device_id ? {hostEnvironment:employee.hostEnvironment, guests:employee.guests} : {})})));
    lines = ['DEVICE ID\tEMPLOYEE ID\tNAME\tDESKTOP ENVIRONMENT', ...rows.flatMap(row => [
      [row.device_id,row.employee_id,row.name || row.employee_name,row.hostEnvironment].map(clean).join('\t').trimEnd(),
      ...(row.guests ?? []).map(vm => '  '+[vm.environment,vm.name,vm.id,'on',row.device_id,'managed by',vm.managedBy,
        vm.sshAlias ? '(vm ssh '+clean(vm.sshAlias)+' --device '+clean(row.device_id)+')' : '(discovery only)'].map(clean).join(' ')),
    ])];
  } else if (command === 'tasks-pause') lines = [(value.unchanged?'Already paused ':'Paused ')+clean(value.taskId)];
  else if (command==='tasks-park'||command==='tasks-cancel') lines=[
    [value.dryRun?'Preview':value.unchanged?'Unchanged':'Verified',value.ticket||value.taskId,
      value.status,value.proposed?'→ '+value.proposed:'',value.runState].map(clean).join(' ')];
  else if (command === 'tasks-assign') lines = ['Updated assignment for '+clean(value.task?.ticketId || value.taskId || 'task')];
  else if (command === 'tasks-groups' && value.action === 'resize_group') lines = [clean(value.id)+' limit '+(value.limit ?? 'unlimited')];
  else if (command === 'tasks-groups') lines = ['SCOPE\tID\tEMPLOYEE\tIN USE\tLIMIT\tQUEUED',...(value.groups || []).map(row =>
    [row.scope,row.id+(row.isolated?' (isolated)':''),row.employeeId || '-',row.inUse,row.limit ?? 'unlimited',row.queued === null ? 'unknown' : row.queued === undefined ? '-' : row.queued+(value.partial ? ' (partial)' : '')].map(clean).join('\t')),
    ...(value.next_cursor ? ['Next cursor: '+value.next_cursor] : [])];
  else if (command === 'tasks-swarm') lines = require('./swarm-report.cjs').render(value,clean);
  else if (command === 'tasks-list') lines = ['TASK\tSTATUS\tEMPLOYEE\tNAME\tTEAM GROUP\tEMPLOYEE GROUP\tWAIT',...(value.tasks || []).map(row =>
    [row.ticketId || row.ticket_id || row.id || row.task_id,row.status,row.employee_name || row.employee_id || 'local',row.name,row.teamConcurrencyId || '-',row.employeeConcurrencyId || '-',row.status==='active'?(row.run_reason || row.latestRunExecution?.reason || '-'):'-'].map(clean).join('\t')),
    ...(value.partial ? ['Partial task list. Check --json for unavailable owners. Update employees that reject concurrency filters.'] : [])];
  else if (command === 'tasks-get') {
    const task = value.task || value.tasks?.[0]?.task_details || value.tasks?.[0];
    lines = task ? ['Task: '+clean(task.ticketId || task.ticket_id || task.id || task.task_id), 'Name: '+clean(task.name),
      'Status: '+clean(task.status),
      ...(value.capacity ? ['Effective limit: '+value.capacity.effective,...value.capacity.groups.map(g=>
        g.scope+' '+clean(g.id)+' '+g.inUse+' in use / '+(g.limit ?? 'unlimited')),clean(value.capacity.reason || '')] : []),
      task.description ? 'Description: '+clean(task.description) : '',value.chatLink ? 'Chat: '+clean(value.chatLink) : ''].filter(Boolean)
      : ['Task unavailable.'];
  } else if (command === 'soul-set') lines = ['Saved soul for '+clean(value.employeeId)+' ('+value.characters+' characters).'];
  else if (command === 'tasks-create' && value.dryRun) lines = ['Preview only. No task created.', 'Employee: '+clean(value.selected)];
  else if (command === 'tasks-create') lines = [...(value.selected ? ['Employee: '+clean(value.selected)] : []),'Task: '+clean(value.task?.ticketId || value.taskId),
    'Name: '+clean(value.task?.name),'Status: '+clean(value.task?.status),
    ...(value.task?.status === 'active' && !value.task.chatSessionId
      ? ['Saved; startup not confirmed. If the task stays idle, open the task in Aglit and choose Run.']
      : [])];
  else if (command === 'chats-list') lines = ['CHAT ID\tTITLE\tLAST ACTIVE\tMODEL\tLAST ERROR',...(value.summaries || []).map(row =>
    [row.id,row.title,row.lastActivity,row.model,row.lastError].map(clean).join('\t'))];
  else if (command === 'chats-stop') lines = ['Stopped chat: '+clean(value.sessionId),'Status: '+clean(value.executionStatus ?? 'not listed')];
  else if (command === 'chats-wait') lines = value.kind
    ? ['Chat: '+clean(value.sessionId),'Title: '+clean(value.title),'Employee: '+clean(value.employeeId),
      'Kind: '+clean(value.kind),'Text: '+clean(value.text)]
    : ['Chat: '+clean(value.sessionId),'Status: '+clean(value.executionStatus),'Outcome: '+clean(value.outcome)];
  else if (command === 'chats-get') lines = ['Chat: '+clean(value.sessionId),'Status: '+clean(value.executionStatus),
    ...(value.waiting ? ['Waiting on '+value.waiting.kind+' '+clean(value.waiting.approvalId)+(value.waiting.tool ? ' ('+clean(value.waiting.tool)+')' : '')+
      (value.waiting.question ? ': '+clean(value.waiting.question) : ''),
      '  Details: '+launcherName()+' approvals list --chat '+clean(value.sessionId)] : []),
    'Todos: '+(value.todoSummary ? JSON.stringify(value.todoSummary) : 'none'),
    ...(value.check ? require('./chat-check.cjs').checkLines(value.check,clean) : []),
    ...(value.history?.truncated ? ['History truncated ('+value.history.reason+'); older replies may remain unread.'] : []),
    ...(value.messages.length ? value.messages.map(message => '\n'+message.content) : [value.history?.truncated ? 'No assistant replies read before the history limit.' : 'No assistant messages.'])];
  else if (command === 'chats-view') lines = ['Chat: '+clean(value.sessionId),'Status: '+clean(value.status),
    'Provider: '+clean(value.provider ?? 'not set'),'Model: '+clean(value.model ?? 'not set'),
    ...(value.messages.length ? value.messages.map(message => '\n'+message.role+': '+message.content.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'')) : ['No recent messages.'])];
  else if (command === 'chats-send'||command==='chats-receipt') lines = ['Delivery: '+clean(value.delivery),'Chat: '+clean(value.sessionId||'-'),'Request: '+clean(value.requestId)];
  else if (['messages-send','tasks-send'].includes(command)) lines = [value.queued ? (value.result.followUpDelivery === 'saved_for_first_run'
    ? 'Saved for the first run of ' : 'Queued task follow-up: ')+clean(value.result.selectedTicketId || value.result.selectedTaskId)
    : 'Follow-up not queued: '+clean(value.result.rationale || value.result.decision), 'Source session: '+clean(value.source_session_id)];
  else if (command === 'pipelines-hotfix') lines = (value.hotfix || []).map(item => [clean(item.stage), clean(item.status), clean(item.run_id || ''), clean(item.error || '')].filter(Boolean).join('\t'));
  else if (command === 'pipelines-candidates') lines = Object.entries(value.stages || {}).flatMap(([stage,entry]) => [
    stage+(entry.deployed ? ' (deployed '+clean(entry.deployed.sourceCommit).slice(0,12)+')' : ''),
    ...entry.candidates.map(item => '  '+[clean(item.sourceCommit).slice(0,12),item.origin,item.deployments?.[0]?.status || 'not deployed',item.subject].map(clean).join('\t'))]);
  else return JSON.stringify(value,null,2)+'\n';
  if (command === 'access-disable') {
    if (value.dryRun) lines.push('Preview only. Disabling access can close remote sessions and SSH. For a transfer, leave it enabled and use Teams.');
    else lines.push('Disabled locally. Verify remote status in the Console. This does not transfer the computer.');
  }
  return [...lines,...notes].join('\n')+'\n';
}
module.exports = {templatePreview,options,validate,managementCommand,format,callInstalledTool};

function concurrencyFields(values) {
  const teamConcurrencyId = values['team-concurrency-id'] ?? values['concurrency-id'] ?? values['concurrency-key'];
  const employeeConcurrencyId = values['employee-concurrency-id'];
  const teamLimit = values['team-max-concurrency'] ?? values['max-concurrency'];
  const employeeLimit = values['employee-max-concurrency'];
  return {...(teamConcurrencyId ? {teamConcurrencyId} : {}),
    ...(employeeConcurrencyId ? {employeeConcurrencyId} : {}),
    ...(teamLimit !== undefined ? {teamMaxConcurrency:Number(teamLimit)} : {}),
    ...(employeeLimit !== undefined ? {employeeMaxConcurrency:Number(employeeLimit)} : {})};
}
