import { createClaudeNativeVoiceClient, type ClaudeNativeVoiceOptions } from './claude-native-client';
import { DELEGATE_INSTRUCTIONS, DELEGATE_TOOL, type VoiceUpstream, type VoiceUpstreamHandlers } from './types';

export type ClaudeNativeAccountTransport = Pick<ClaudeNativeVoiceOptions,
  'organizationId' | 'conversationId' | 'openSocket' | 'language' | 'timezone'> & {
  /** Authenticated on the original device; fixed same-origin tool-result URL only. */
  postToolResult(url: string, body: string, signal: AbortSignal): Promise<{ ok: boolean; status?: number }>;
};
export function createClaudeNativeUpstream(options: ClaudeNativeAccountTransport & {
  voice?: string; model?: string; signal?: AbortSignal; handlers: VoiceUpstreamHandlers;
}): VoiceUpstream {
  const lifetime = new AbortController();
  const signal = options.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal;
  const pending = new Set<string>(), delivered = new Set<string>();
  const blocks = new Map<number, { id: string; input: string }>();
  let closed = false;
  const close = () => { if (closed) return; closed = true; lifetime.abort(); client.close(); };
  const fail = () => { if (!closed) { options.handlers.onError(Error('Claude native voice request failed')); close(); } };
  const deliver = (id: string, value: unknown) => {
    if (delivered.has(id)) return;
    const input = value as { request?: unknown } | undefined;
    if (!input || typeof input.request !== 'string' || !input.request.trim() || Buffer.byteLength(input.request) > 262144 || pending.size >= 32) { fail(); return; }
    delivered.add(id); pending.add(id);
    options.handlers.onToolCall({ callId: id, name: DELEGATE_TOOL.name, arguments: JSON.stringify({ request: input.request }) });
  };
  const client = createClaudeNativeVoiceClient({
    ...options, signal,
    tools: [{ name: DELEGATE_TOOL.name, description: DELEGATE_INSTRUCTIONS, input_schema: DELEGATE_TOOL.parameters }],
    onAudio: pcm => options.handlers.onAudio(Buffer.from(pcm)),
    onError: error => options.handlers.onError(error),
    onClose: () => { closed = true; lifetime.abort(); options.handlers.onClose(); },
    onEvent(frame) {
      if (frame.type === 'message_sse') {
        const event = frame.event as { type?: string; data?: { index?: number; content_block?: Record<string, unknown>; delta?: { partial_json?: unknown } } } | undefined;
        const data = event?.data;
        if (data && Number.isInteger(data.index)) {
          const index = data.index!, block = data.content_block;
          if (event?.type === 'content_block_start' && block?.type === 'tool_use') {
            if (block.name !== DELEGATE_TOOL.name || typeof block.id !== 'string' || !block.id || blocks.size >= 32) { fail(); return; }
            blocks.set(index, { id: block.id, input: '' });
          } else if (event?.type === 'content_block_delta' && blocks.has(index)) {
            const text = data.delta?.partial_json;
            if (typeof text === 'string') {
              const block = blocks.get(index)!; block.input += text;
              if (Buffer.byteLength(block.input) > 262144) { fail(); return; }
            }
          } else if (event?.type === 'content_block_stop' && blocks.has(index)) {
            const block = blocks.get(index)!; blocks.delete(index);
            let input: unknown; try { input = JSON.parse(block.input); } catch { fail(); return; }
            deliver(block.id, input); 
          }
        }
        return;
      }
      // The native TTS stream finishes with playback_end; message_complete
      // can describe only the submitted human text and is not an audio boundary.
      if (frame.type === 'playback_end') { options.handlers.onSpeechEnd?.(); return; }
      if (frame.type !== 'message_complete') return;
      const data = frame.data as { sender?: string; content?: Array<Record<string, unknown>> } | undefined;
      if (!data || !Array.isArray(data.content)) return;
      const text = data.content.filter(p => p.type === 'text' && typeof p.text === 'string').map(p => p.text).join('');
      if (text) options.handlers.onTranscript(data.sender === 'human' ? 'user' : 'assistant', text);
      if (data.sender === 'assistant') options.handlers.onSpeechEnd?.();
      for (const block of data.content) {
        if (block.type !== 'tool_use' || block.name !== DELEGATE_TOOL.name ||
            typeof block.id !== 'string' || !block.id || block.id.length > 256 || delivered.has(block.id)) continue;
        deliver(block.id, block.input);
      }
    },
  });
  void client.ready.then(() => { if (!closed) options.handlers.onReady(); }).catch(() => {});
  const toolResult = (callId: string, output: string) => {
    if (closed || !pending.delete(callId)) throw Error('Original pending Claude voice tool call required');
    const body = JSON.stringify({ tool_use_id: callId, content: [{ type: 'text', text: output }], is_error: false });
    if (Buffer.byteLength(body) > 1048576) { fail(); throw Error('Claude voice tool result too large'); }
    // No retries: an interrupted tool-result POST has an uncertain outcome.
    void options.postToolResult('https://claude.ai/api/organizations/' + options.organizationId +
      '/chat_conversations/' + options.conversationId + '/tool_result', body, signal)
      .then(result => {
        if (result.ok || closed) return;
        const status = Number.isInteger(result.status) && result.status! >= 100 && result.status! <= 599 ? result.status : undefined;
        const error = Object.assign(Error('Claude native tool result rejected' + (status ? ' (HTTP ' + status + ')' : '')), {
          code: status === 401 || status === 403 ? 'CLAUDE_VOICE_AUTH_REQUIRED' : 'CLAUDE_VOICE_TOOL_RESULT_FAILED',
        });
        try { options.handlers.onError(error); } finally { close(); }
      }).catch(() => fail());
  };
  return { inputRate: client.inputRate, outputRate: client.outputRate,
    sendPcm: pcm => client.sendPcm(pcm),
    sendText: text => client.sendText(text),
    speak(text) {
      const callId = pending.values().next().value;
      if (callId) toolResult(callId, text);
      else client.sendText('Read this employee response aloud verbatim, without adding anything: ' + text);
    },
    toolResult,
    // Native endpointer owns turn boundaries; continuous PCM is not buffered into STT.
    finishInput() {},
    close,
  };
}
