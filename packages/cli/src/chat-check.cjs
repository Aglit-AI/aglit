'use strict';

function inspectChat(result,detail) {
  const {executionStatus:status,waiting,lastError,todoSummary,messages} = result;
  const context = detail.sessionContext ?? {};
  const checklist = context.checklist ?? null;
  const todos = checklist?.todos ?? [];
  const open = todoSummary?.unresolved > 0 ||
    todos.some(item => ['pending','in_progress','processing'].includes(item.status));
  const times = [detail.lastActivity,...detail.messages.map(m => m.timestamp),...todos.map(t => t.updatedAt)]
    .map(t => typeof t === 'number' ? t : Date.parse(t)).filter(t => Number.isFinite(t) && t > 0 && t < 8.64e15);
  const latest = times.reduce((a,b) => Math.max(a,b),0);
  const idleMinutes = latest ? Math.max(0,Math.floor((Date.now()-latest)/60000)) : null;
  const assets = new Set();
  for (const message of messages) {
    for (const [uri] of message.content.matchAll(/\/session-assets\/[^\s)<>"'\]]+/g)) {
      if (uri.startsWith('/session-assets/'+result.employeeId+'/'+result.sessionId+'/')) assets.add(uri);
    }
  }
  const blocking = detail.blockingReason ?? context.blockingReason;
  let state = status, reason = null;
  if (waiting) {
    state = waiting.kind;
    reason = waiting.question || 'Waiting for '+waiting.kind;
  } else if (['blocked','interrupted','failed'].includes(status)) {
    reason = blocking || lastError || 'Execution '+status;
  } else if (status === 'unfinished' || (status === 'completed' && open)) {
    state = 'unfinished';
    reason = 'Stopped with open todos';
  } else if (status === 'queued') {
    reason = blocking || 'Waiting to start';
  } else if (['running','resuming'].includes(status)) {
    if (idleMinutes >= 15) {
      state = 'quiet';
      reason = 'No recorded activity for '+idleMinutes+' min. A long tool call may still be running.';
    } else if (!latest) reason = 'Last activity unavailable';
  } else if (lastError) {
    state = 'error';
    reason = lastError;
  }
  return {state,reason,lastActivity:latest ? new Date(latest).toISOString() : null,idleMinutes,
    checklist,replyAssets:[...assets]};
}

function checkLines(check,clean) {
  const {state,reason,lastActivity,checklist,replyAssets} = check;
  const lines = ['Check: '+clean(state)+(reason ? ' — '+clean(reason) : ''),
    'Last activity: '+(lastActivity || 'unknown')];
  if (!checklist) lines.push('Checklist unavailable on this read.');
  else {
    for (const item of checklist.todos) {
      lines.push('  ['+clean(item.status)+'] '+clean(item.content)+' ('+clean(item.id)+')');
      const note = item.completionSummary || item.cancelledReason;
      if (note) lines.push('    '+clean(note));
      if (item.proof) lines.push('    Proof'+(item.proof.success === false ? ' (failed)' : '')+
        ': '+clean(item.proof.assetUri || item.proof.id));
      else if (item.status === 'completed') lines.push('    No proof attached');
    }
    if (checklist.truncated) lines.push('Partial checklist: '+checklist.todos.length+' of '+checklist.total);
  }
  for (const uri of replyAssets) lines.push('Reply asset: '+clean(uri));
  return lines;
}

module.exports = {inspectChat,checkLines};
