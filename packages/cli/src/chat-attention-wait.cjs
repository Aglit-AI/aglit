'use strict';

// Consume the device's existing execution and todo-attention feeds. No polling.
async function follow(configPath, attention, signal, visit, opened = () => {}) {
  const response = await require('./control.cjs').control(configPath, 'chat-inventory-events', {attention, signal});
  if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    await response.body?.cancel();
    throw Error('Chat inventory stream unavailable (HTTP '+response.status+').');
  }
  opened();
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) throw Error('Chat inventory stream disconnected before attention was found.');
      buffer += decoder.decode(value, {stream:true});
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const data = buffer.slice(0,boundary.index).split(/\r?\n/)
          .filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /,'')).join('\n');
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (data.length > 2 * 1024 * 1024) throw Error('Chat inventory event exceeds the CLI stream limit.');
        if (data) {
          const result = await visit(JSON.parse(data));
          if (result) return result;
        }
      }
      if (buffer.length > 2 * 1024 * 1024) throw Error('Chat inventory event exceeds the CLI stream limit.');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function waitForAnyChat(configPath, request, employeeId, timeout, callInstalledTool) {
  // Reconnect when an update restarts the runtime; each connection re-reads the full
  // inventory, so attention raised during the restart is still found.
  const deadline = AbortSignal.timeout(timeout * 1000);
  const reconnect = require('./wait-reconnect.cjs').reconnectPolicy(deadline);
  while (!deadline.aborted) {
    try {
      const found = await watchAnyChat(configPath, request, employeeId, deadline, callInstalledTool, reconnect.connected);
      if (found) return found;
    } catch (error) {
      if (deadline.aborted) break;
      await reconnect.after(error);
    }
  }
  return {outcome:'timeout'};
}

async function watchAnyChat(configPath, request, employeeId, deadline, callInstalledTool, opened) {
  const controller = new AbortController(), signal = AbortSignal.any([deadline, controller.signal]);
  let initialAttention;
  let initialReady;
  const initialInventory = new Promise(resolve => { initialReady = resolve; });
  const call = args => callInstalledTool(input => request({...input,signal}), employeeId,
    'Read chats needing attention', 'p1_chat', args);
  const result = (row, kind, text) => ({outcome:'attention',sessionId:row.sessionId,employeeId,
    title:row.title ?? row.taskName ?? '',kind,text:String(text || '').slice(0,8000)});
  async function waiting(sessionId) {
    const {conversation} = await call({action:'get',employee_id:employeeId,session_id:sessionId,
      include_messages:false,include_tool_executions:false,include_full_tool_data:false});
    if (conversation?.id !== sessionId) return;
    const paused = conversation.pausedAction;
    if (paused?.status !== 'pending') return;
    const args = paused.tool?.arguments ?? {};
    const text = args.x_aglit_ai_approval_request || paused.message ||
      (Array.isArray(args.questions) ? args.questions.map(item => item.question || item.title).filter(Boolean).join('\n') : '');
    return result({sessionId,title:conversation.title},paused.type === 'manual' ? 'question' : 'approval',text);
  }
  const refresh = /approval|paused|question|user_input|execution_status|session_activity|session_stop|session_finalized|session_provider_released/;
  try {
    // Both handlers subscribe before emitting their initial inventory. Read details
    // only for changed candidates, so chats created after invocation are included.
    const execution = follow(configPath,false,signal,async frame => {
      if (frame.type === 'error') throw Error(frame.error || 'Chat execution stream failed.');
      if (frame.type === 'sessions') {
        try {
          for (const row of frame.sessions ?? []) {
            if (row.employeeId === employeeId && row.pausedAction?.status === 'pending') {
              const found = await waiting(row.sessionId);
              if (found) { initialAttention = found; return found; }
            }
          }
        } finally { initialReady(); }
      } else if (frame.type === 'session_event' && frame.employeeId === employeeId && refresh.test(frame.event?.type ?? '')) {
        return waiting(frame.sessionId);
      }
    }, opened);
    const todos = follow(configPath,true,signal,async frame => {
      if (frame.type === 'error' || frame.todoAttentionIncomplete)
        throw Error(frame.error || 'Stopped-chat todo inventory is unavailable.');
      // Prefer an already-pending question/approval over an older stopped chat.
      await initialInventory;
      if (initialAttention) return initialAttention;
      for (const row of frame.openTodoChats ?? []) {
        if (row.employeeId !== employeeId) continue;
        const found = await waiting(row.sessionId);
        if (found) return found;
        return result(row,'stopped',row.lastReply || row.openTodos?.map(item => item.content).join('\n') ||
          'Stopped with '+row.openTodoCount+' open todos.');
      }
    }, opened);
    // The losing stream rejects once it is aborted below; that is not a failure.
    execution.catch(() => {});
    todos.catch(() => {});
    return await Promise.race([execution,todos]);
  } finally {
    controller.abort();
  }
}

// One ordinary CLI invocation per employee preserves each device's existing
// authorization and SSH forwarding. Cancel losing process groups and tunnels.
async function waitForEmployees(employees, timeout) {
  const {spawn} = require('node:child_process');
  const {name} = require('./environment.cjs').current();
  const children = new Set();
  const stop = () => {
    for (const child of children) {
      try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGTERM'); } catch {}
    }
  };
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  try {
    return await Promise.race(employees.map(employeeId => new Promise((resolve,reject) => {
      const child = spawn(process.execPath,[require('node:path').join(__dirname,'../bin/aglit.cjs'),
        '--environment',name,'chats','wait','--any','--employee',employeeId,'--timeout',String(timeout),'--json'],
        {stdio:['ignore','pipe','pipe'],detached:process.platform !== 'win32'});
      children.add(child);
      let output = '', error = '';
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data',data => {
        output += data;
        if (output.length > 2 * 1024 * 1024) { child.kill(); reject(Error('Employee wait output exceeds the CLI limit.')); }
      });
      child.stderr.on('data',data => { error = (error + data).slice(-8000); });
      child.once('error',reject);
      child.once('close',code => {
        children.delete(child);
        if (code === 124) return resolve({outcome:'timeout'});
        if (code !== 0) return reject(Error('Wait failed for employee '+employeeId+': '+error.trim()));
        try {
          const value = JSON.parse(output);
          if (value.outcome !== 'attention' || value.employeeId !== employeeId ||
              !['question','approval','stopped'].includes(value.kind) || typeof value.sessionId !== 'string')
            throw Error('Invalid employee wait response.');
          resolve(value);
        } catch (cause) { reject(cause); }
      });
    })));
  } finally {
    stop();
    process.removeListener('SIGINT',stop);
    process.removeListener('SIGTERM',stop);
  }
}

module.exports = {waitForAnyChat,waitForEmployees};
