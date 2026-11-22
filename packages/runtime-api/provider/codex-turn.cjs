const { codexTextInput, resolveCodexUserInput, submitCodexFollowUp } = require('./codex-adapter.cjs');
const { projectCodexResponse } = require('./codex-response-stream.cjs');
const { formatUntrustedToolData } = require('./prompt.cjs');

/** One native turn. Transport, tool policy/execution and UI persistence are supplied by the host. */
async function runCodexTurn(options) {
  const { harness, threadId, signal } = options;
  const tools = new AbortController();
  const questions = new Map();
  const followUps = new Map();
  let turnId = options.observeTurnId ?? null, output = '', completedNormally = false, settled = false;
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
        if (options.input && !serverCall && envelope.method === 'item/completed' && params.item?.type === 'userMessage') return;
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
            .catch(error => {
              // Execution failures belong to the tool result. Only a failed
              // transport/reply or an explicit stop may end the native turn.
              // Never retry a potentially partially executed action here.
              if (envelope.method !== 'item/tool/call' || tools.signal.aborted) throw error;
              return { contentItems: [{ type: 'inputText', text: formatUntrustedToolData(error instanceof Error ? error.message : 'Tool execution failed') }], success: false };
            })
            .then(result => options.reply(envelope.id, result)).catch(error => finish(error));
        }
        return;
      }
      if (envelope.method === 'item/completed' && params.item?.type === 'userMessage') {
        const receipt = followUps.get(params.item.clientId);
        if (receipt) { followUps.delete(params.item.clientId); receipt.resolve(true); }
      }
      if (options.observeTurnId && envelope.method === 'item/completed' && params.item?.type === 'userMessage') {
        const item = params.item;
        const text = (item.content ?? []).filter(part => part.type === 'text' && typeof part.text === 'string')
          .map(part => part.text).join('\n');
        if (typeof item.id === 'string' && text) void publish({ type: 'user_message', id: item.id,
          text, threadId, turnId });
      }
      for (const event of projectCodexResponse(envelope)) {
        void publish(event);
        if (event.type === 'message') {
          output += (output ? '\n' : '') + event.text;
          options.message?.(event.text);
        }
      }
      if (envelope.method === 'turn/completed') {
        if (params.turn?.status === 'completed' || options.observeTurnId && params.turn?.status === 'interrupted') { completedNormally = true; finish(); }
        else finish(new Error(params.turn?.error?.message || (signal.aborted ? 'Stopped. Your files are saved.' : 'Codex could not complete this turn')));
      }
    } catch (error) { finish(error); }
  };
  const detachFollowUp = options.followUp?.(async (text, clientUserMessageId) => {
    // A completed turn must never receive a steer for a different turn.
    if (settled || signal.aborted || !turnId) return false;
    let resolve, reject;
    const receipt = new Promise((yes, no) => { resolve = yes; reject = no; });
    void receipt.catch(() => {});
    followUps.set(clientUserMessageId, { resolve, reject });
    try {
      const submitted = await submitCodexFollowUp(harness, { threadId, turnId, clientUserMessageId, input: [codexTextInput(text)] });
      if (submitted === null) { followUps.delete(clientUserMessageId); return false; }
      return await receipt;
    } catch (error) {
      followUps.delete(clientUserMessageId);
      throw error;
    }
  });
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
    const result = options.observeTurnId ? { turn: { id: options.observeTurnId } } : await harness.submit({ threadId, clientUserMessageId: options.clientUserMessageId, ...(options.additionalContext ? { additionalContext: options.additionalContext } : {}), input: options.input ?? [codexTextInput(options.text)] }, late => {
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
    detachFollowUp?.();
    for (const receipt of followUps.values()) receipt.reject(new Error('Native follow-up delivery is unconfirmed; the saved message is retained.'));
    followUps.clear();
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

/** Bounded delivery for native turns that can arrive while the previous final is being saved. */
function createCodexTurnEventBroker(options) {
  const turns = new Map(), retired = new Set(); let closed = false;
  const reject = message => { if (message.id !== undefined && message.method) options.rejectCall(message); };
  const close = () => {
    if (closed) return; closed = true;
    for (const lane of turns.values()) for (const message of lane.pending) reject(message);
    turns.clear();
  };
  return {
    receive(message) {
      if (closed || message.params?.threadId !== options.threadId) return;
      if (!options.current()) { close(); return; }
      const id = message.method === 'turn/started' || message.method === 'turn/completed'
        ? message.params.turn?.id : message.params.turnId;
      if (typeof id !== 'string') return;
      if (retired.has(id)) { reject(message); return; }
      let lane = turns.get(id);
      if (!lane) { lane = { pending: [], bytes: 0 }; turns.set(id, lane); }
      if (lane.listener) { lane.listener(message); return; }
      lane.bytes += JSON.stringify(message).length;
      if (turns.size > 4 || lane.pending.length >= 128 || lane.bytes > 1000000) {
        reject(message); close(); options.failed(); return;
      }
      lane.pending.push(message);
    },
    subscribe(turnId, listener) {
      if (closed || !options.current() || retired.has(turnId)) throw Error('Original native event owner unavailable');
      let lane = turns.get(turnId);
      if (!lane) { lane = { pending: [], bytes: 0 }; turns.set(turnId, lane); }
      if (lane.listener) throw Error('Native turn already has a consumer');
      lane.listener = listener;
      for (const message of lane.pending.splice(0)) listener(message);
      lane.bytes = 0;
      return () => { if (turns.get(turnId) !== lane) return;
        turns.delete(turnId); retired.add(turnId);
        if (retired.size > 256) retired.delete(retired.values().next().value);
      };
    },
    close,
  };
}
module.exports.createCodexTurnEventBroker = createCodexTurnEventBroker;
