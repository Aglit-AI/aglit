const { codexTextInput, resolveCodexUserInput } = require('./codex-adapter.cjs');
const { projectCodexResponse } = require('./codex-response-stream.cjs');

/** One native turn. Transport, tool policy/execution and UI persistence are supplied by the host. */
async function runCodexTurn(options) {
  const { harness, threadId, signal } = options;
  const tools = new AbortController();
  const questions = new Map();
  let turnId = null, output = '', completedNormally = false, settled = false;
  const early = [];
  let earlySize = 0, publications = Promise.resolve();
  let finish;
  const done = new Promise((resolve, reject) => {
    finish = error => {
      if (settled) return;
      settled = true;
      error ? reject(error) : resolve();
    };
  });
  void done.catch(() => {});
  const publish = event => {
    publications = publications.then(() => options.publish?.(event));
    void publications.catch(error => finish(error));
    return publications;
  };
  const rejectCall = envelope => {
    if (envelope.id !== undefined && envelope.method) void options.reply(envelope.id).catch(() => {});
  };
  const receive = envelope => {
    try {
      const params = envelope.params;
      if (envelope.method === 'bridge/failed') { finish(new Error('Codex disconnected')); return; }
      if (settled) { rejectCall(envelope); return; }
      const serverCall = envelope.id !== undefined && Boolean(envelope.method);
      if (params?.threadId !== threadId || (serverCall && !options.handleServerRequest && !options.requestUserInput)) { rejectCall(envelope); return; }
      if (envelope.method === 'serverRequest/resolved') {
        questions.get(`${typeof params.requestId}:${params.requestId}`)?.abort();
        return;
      }
      if (!serverCall && !['item/agentMessage/delta', 'item/completed', 'turn/completed'].includes(envelope.method ?? '')) return;
      const eventTurnId = envelope.method === 'turn/completed' ? params.turn?.id : params.turnId;
      if (typeof eventTurnId !== 'string') { rejectCall(envelope); return; }
      if (!turnId) {
        const size = JSON.stringify(envelope).length;
        if (early.length >= 128 || earlySize + size > 1_000_000) {
          rejectCall(envelope); tools.abort(); finish(new Error('Codex sent too many events before starting the turn'));
        } else { early.push(envelope); earlySize += size; }
        return;
      }
      if (eventTurnId !== turnId) { rejectCall(envelope); return; }
      options.progress?.();
      if (serverCall || (envelope.method === 'item/agentMessage/delta' && typeof params.delta === 'string' && params.delta) ||
          (envelope.method === 'item/completed' && params.item?.type === 'agentMessage' && params.item.text)) options.firstResponse?.();
      if (serverCall) {
        // Policy remains with the tool owner. An unhandled request is denied, never auto-approved.
        if (envelope.method === 'item/tool/requestUserInput' && options.requestUserInput) {
          const key = `${typeof envelope.id}:${envelope.id}`, controller = new AbortController();
          const abortQuestion = () => controller.abort();
          tools.signal.addEventListener('abort', abortQuestion, { once: true });
          questions.set(key, controller);
          void resolveCodexUserInput(params, { threadId, turnId, signal: controller.signal, request: options.requestUserInput })
            .then(result => { if (!controller.signal.aborted) return options.reply(envelope.id, result); })
            .catch(error => { if (!controller.signal.aborted) finish(error); })
            .finally(() => { tools.signal.removeEventListener('abort', abortQuestion); questions.delete(key); });
        } else {
          void Promise.resolve().then(() => options.handleServerRequest?.(envelope, tools.signal, publish))
            .then(result => options.reply(envelope.id, result)).catch(error => finish(error));
        }
        return;
      }
      for (const event of projectCodexResponse(envelope)) {
        void publish(event);
        if (event.type === 'message') {
          output += (output ? '\n' : '') + event.text;
          options.message?.(event.text);
        }
      }
      if (envelope.method === 'turn/completed') {
        if (params.turn?.status === 'completed') { completedNormally = true; finish(); }
        else finish(new Error(params.turn?.error?.message || (signal.aborted ? 'Stopped. Your files are saved.' : 'Codex could not complete this turn')));
      }
    } catch (error) { finish(error); }
  };
  const unsubscribe = options.subscribe(receive);
  const abort = () => {
    tools.abort();
    if (turnId) void harness.interrupt(threadId, turnId).catch(() => {});
    finish(new Error('Stopped. Your files are saved.'));
  };
  const timer = setTimeout(abort, options.timeoutMs ?? 180000);
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal.aborted) throw new Error('Stopped. Your files are saved.');
    const result = await harness.submit({ threadId, clientUserMessageId: options.clientUserMessageId, input: options.input ?? [codexTextInput(options.text)] }, late => {
      if (typeof late?.turn?.id === 'string') void harness.interrupt(threadId, late.turn.id).catch(() => {});
    });
    turnId = result.turn.id;
    options.started?.(turnId);
    if (signal.aborted) abort();
    const buffered = early.splice(0); earlySize = 0;
    for (const envelope of buffered) receive(envelope);
    await done;
    let publicationTimer;
    try {
      await Promise.race([publications, new Promise((_, reject) => {
        publicationTimer = setTimeout(() => reject(new Error('Saving the completed messages timed out. The task remains interrupted; check saved messages before starting again.')), 5000);
      })]);
    } finally { clearTimeout(publicationTimer); }
    return output;
  } finally {
    for (const envelope of early.splice(0)) rejectCall(envelope);
    clearTimeout(timer); signal.removeEventListener('abort', abort); tools.abort(); unsubscribe();
    let drainTimer;
    try {
      await Promise.race([publications.catch(() => {}), new Promise(resolve => { drainTimer = setTimeout(resolve, 5000); })]);
    } finally { clearTimeout(drainTimer); }
    if (!completedNormally) {
      if (turnId) void harness.interrupt(threadId, turnId).catch(() => {});
      options.interrupted?.();
    }
  }
}
module.exports = { runCodexTurn };
