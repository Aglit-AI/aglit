/** Account-bound Codex voice negotiation. Hosts own credentials and microphone capture. */
function createCodexVoiceGateway(rpc, ready, supportedVoices, thread) {
  let closed = false;
  let active = null;
  const stopThread = (threadId, generation) => rpc.provider === 'codex' && rpc.generation === generation
    ? rpc.request('thread/realtime/stop', { threadId }).then(() => {}, () => {}) : Promise.resolve();
  const gateway = {
    async answerOffer(input) {
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['callId', 'sdp', 'voice'].includes(key)) ||
          typeof input.callId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(input.callId) ||
          typeof input.sdp !== 'string' || input.sdp.length > 65536 || !input.sdp.startsWith('v=0') || !/^m=audio /m.test(input.sdp) ||
          !supportedVoices.some(voice => voice === input.voice)) throw new Error('Invalid voice offer');
      if (closed || !ready()) throw new Error('Open your connected computer before starting Voice.');
      if (rpc.provider !== 'codex') throw new Error('The selected provider has no connected speech endpoint. Codex Voice currently requires a ChatGPT account.');
      if (active) throw new Error('A voice call is already starting or active.');
      let rejectAnswer;
      let resolveAnswer;
      const answer = new Promise((resolve, reject) => { resolveAnswer = resolve; rejectAnswer = reject; });
      // Cancellation may happen while thread/start is still in flight.
      void answer.catch(() => {});
      const call = { id: input.callId, threadId: undefined, cancel: () => rejectAnswer(new Error('Voice start was cancelled.')) };
      active = call;
      let generation;
      let stage = 'native_thread';
      const startedAt = Date.now();
      const current = () => !closed && active === call && ready() && rpc.provider === 'codex' && rpc.generation === generation;
      const unsubscribe = rpc.subscribe(message => {
        if (message.method === 'bridge/failed') { call.cancel(); return; }
        if (!call.threadId || message.params?.threadId !== call.threadId) return;
        if (message.method === 'thread/realtime/sdp') {
          const sdp = message.params.sdp;
          if (typeof sdp !== 'string' || sdp.length > 65536 || !sdp.startsWith('v=0')) rejectAnswer(new Error('Codex returned an invalid voice answer.'));
          else resolveAnswer({ sdp });
        } else if (message.method === 'thread/realtime/error' || message.method === 'thread/realtime/closed') {
          rejectAnswer(new Error(message.params.message || 'Codex voice disconnected.'));
        }
      });
      const timer = setTimeout(() => rejectAnswer(new Error('Codex voice took too long to connect. Please try again.')), 20000);
      try {
        generation = rpc.generation;
        call.generation = generation;
        if (!thread || typeof thread.getThreadId !== 'function') throw new Error('Open the native chat before starting Voice.');
        call.threadId = await thread.getThreadId();
        if (typeof call.threadId !== 'string' || !call.threadId) throw new Error('Native chat is not ready for Voice.');
        if (!current()) throw new Error('Voice start was cancelled.');
        stage = 'thread/realtime/start';
        // AVAS requires the quicksilver=v2 header emitted by native realtime v3.
        // The phone's pinned client supports this protocol; WebRTC's v1 default does not.
        await Promise.all([
          answer,
          rpc.request('thread/realtime/start', {
            threadId: call.threadId, transport: { type: 'webrtc', sdp: input.sdp },
            outputModality: 'audio', voice: input.voice, version: 'v3',
          }),
        ]);
        if (!current()) throw new Error('Voice start was cancelled.');
        return await answer;
      } catch (error) {
        // Bounded diagnostics contain no SDP, tokens, account identifiers or raw upstream payloads.
        const message = typeof error?.message === 'string' ? error.message : '';
        const status = /\b(?:HTTP|status|code)\s*[:=]?\s*([45]\d\d)\b/i.exec(message)?.[1];
        const category = /404|not found|does not exist/i.test(message) ? 'not_found'
          : /401|403|unauthori[sz]ed|forbidden/i.test(message) ? 'authorization'
          : /cancel|abort/i.test(message) ? 'cancelled'
          : /timed? out|too long/i.test(message) ? 'timeout' : 'native_error';
        console.warn('[CodexVoice]', { stage, category,
          ...(typeof error?.code === 'number' ? { code: error.code } : {}),
          ...(status ? { status: Number(status) } : {}), elapsedMs: Date.now() - startedAt });
        if (call.threadId) await stopThread(call.threadId, generation);
        if (active === call) active = null;
        if (error?.code === -32601) throw new Error('This installation needs an update to connect Codex Voice.');
        if (category === 'not_found') throw Object.assign(new Error('Codex Voice is unavailable on this account or installation.'), { code: 'CODEX_VOICE_UNAVAILABLE' });
        throw error;
      } finally {
        clearTimeout(timer);
        unsubscribe();
      }
    },
    async stop(callId) {
      if (typeof callId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(callId)) throw new Error('Invalid voice call');
      const call = active;
      if (!call || call.id !== callId) return;
      active = null;
      call.cancel();
      if (call.threadId) await stopThread(call.threadId, call.generation);
    },
  };
  return { gateway, close() { closed = true; if (active) void gateway.stop(active.id); } };
}

/** Presentation follows native capability when present, otherwise the resolved provider. */
function supportsCodexVoice(provider, nativeAvailable) {
  return typeof nativeAvailable === 'boolean' ? nativeAvailable : provider === 'codex';
}
function codexVoicePlanEligible(plan) {
  return typeof plan === 'string' && ['plus', 'pro', 'prolite', 'pro_lite', 'team', 'business', 'enterprise', 'edu', 'ent26'].includes(plan);
}
module.exports = { createCodexVoiceGateway, supportsCodexVoice, codexVoicePlanEligible };
