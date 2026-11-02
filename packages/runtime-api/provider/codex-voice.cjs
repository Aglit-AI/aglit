/** Account-bound Codex voice negotiation. Hosts own credentials and microphone capture. */
function createCodexVoiceGateway(rpc, ready, supportedVoices) {
  let closed = false;
  let active = null;
  const stopThread = (threadId) => rpc.request('thread/realtime/stop', { threadId }).then(() => {}, () => {});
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
        const opening = rpc.request('thread/start', { ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only', dynamicTools: [] });
        void opening.then(result => {
          if (active !== call && typeof result?.thread?.id === 'string') void stopThread(result.thread.id);
        }, () => {});
        const result = await Promise.race([opening, answer]);
        generation = rpc.generation;
        if (typeof result?.thread?.id !== 'string' || !result.thread.id) throw new Error('Codex did not open a voice session.');
        call.threadId = result.thread.id;
        if (!current()) throw new Error('Voice start was cancelled.');
        await Promise.all([
          answer,
          rpc.request('thread/realtime/start', {
            threadId: call.threadId, transport: { type: 'webrtc', sdp: input.sdp },
            outputModality: 'audio', voice: input.voice, model: 'gpt-live-1-codex',
            version: 'v3', clientManagedHandoffs: true, delegationAckFiller: false,
            includeStartupContext: false,
            prompt: 'You are the voice transport for Aglit. Delegate every user request to the client immediately using the exact words spoken. Never perform work, answer requests, approve tools, or greet. Remain silent while work is running. Read only client-supplied speakable context faithfully.',
          }),
        ]);
        if (!current()) throw new Error('Voice start was cancelled.');
        return await answer;
      } catch (error) {
        if (call.threadId) await stopThread(call.threadId);
        if (active === call) active = null;
        if (error?.code === -32601) throw new Error('This installation needs an update to connect Codex Voice.');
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
      if (call.threadId) await stopThread(call.threadId);
    },
  };
  return { gateway, close() { closed = true; if (active) void gateway.stop(active.id); } };
}

/** Presentation follows native capability when present, otherwise the resolved provider. */
function supportsCodexVoice(provider, nativeAvailable) {
  return typeof nativeAvailable === 'boolean' ? nativeAvailable : provider === 'codex';
}
module.exports = { createCodexVoiceGateway, supportsCodexVoice };
