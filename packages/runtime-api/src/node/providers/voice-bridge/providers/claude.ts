import { DELEGATE_INSTRUCTIONS, DELEGATE_TOOL, secret, voiceError, type VoiceUpstream, type VoiceUpstreamHandlers } from './types';

const frameLimit = 2 * 1024 * 1024;

/** Claude has no live audio socket. Speech in and out are injected; the turn itself is Messages. */
export type ClaudeSpeech = {
  transcribe(pcm: Buffer, sampleRate: number, signal: AbortSignal): Promise<string>;
  synthesize(text: string, signal: AbortSignal): Promise<Buffer>;
};

type Content = Record<string, unknown>;

export function createClaudeUpstream(options: {
  apiKey: string;
  model?: string;
  speech: ClaudeSpeech;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  handlers: VoiceUpstreamHandlers;
}): VoiceUpstream {
  const apiKey = secret(options.apiKey);
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const pending: string[] = [];
  const messages: Array<{ role: 'user' | 'assistant'; content: string | Content[] }> = [];
  let captured = Buffer.alloc(0);
  let closed = false;
  let turn: Promise<void> = Promise.resolve();
  if (options.signal?.aborted) throw new Error('Voice session closed');
  options.signal?.addEventListener('abort', () => close(), { once: true });
  const fail = (error: unknown) => { if (!closed) options.handlers.onError(voiceError(error)); };
  const close = () => { if (closed) return; closed = true; controller.abort(); };
  const speakText = async (text: string) => {
    const pcm = await options.speech.synthesize(text, controller.signal);
    if (closed) return;
    options.handlers.onAudio(pcm);
    options.handlers.onTranscript('assistant', text);
  };
  const complete = async (user: string | Content[]) => {
    messages.push({ role: 'user', content: user });
    const response = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: options.model || 'claude-sonnet-4-6',
        max_tokens: 1024,
        system: DELEGATE_INSTRUCTIONS,
        tools: [{ name: DELEGATE_TOOL.name, description: DELEGATE_TOOL.description, input_schema: DELEGATE_TOOL.parameters }],
        messages,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('Claude voice rejected the turn (HTTP ' + response.status + ')');
    }
    const body = await response.json() as { content?: Content[] };
    const content = Array.isArray(body.content) ? body.content : [];
    messages.push({ role: 'assistant', content });
    const tools = content.filter(part => part.type === 'tool_use' && typeof part.id === 'string' && typeof part.name === 'string');
    if (tools.length) {
      for (const part of tools) {
        const callId = String(part.id);
        pending.push(callId);
        const input = part.input;
        options.handlers.onToolCall({
          callId, name: String(part.name), arguments: typeof input === 'string' ? input : JSON.stringify(input ?? {}),
        });
      }
      return;
    }
    const text = content.filter(part => part.type === 'text' && typeof part.text === 'string').map(part => String(part.text)).join('');
    if (text) await speakText(text);
  };
  const enqueue = (work: () => Promise<void>) => {
    turn = turn.then(work).catch(fail);
  };
  queueMicrotask(() => { if (!closed) options.handlers.onReady(); });
  return {
    inputRate: 16000,
    outputRate: 24000,
    sendPcm(pcm) {
      if (captured.length + pcm.length > frameLimit) throw new Error('Voice audio frame too large');
      captured = Buffer.concat([captured, pcm]);
    },
    sendText(text) { enqueue(() => complete(text)); },
    speak(text) {
      enqueue(async () => {
        const callId = pending.shift();
        if (callId) messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, content: text }] });
        await speakText(text);
      });
    },
    toolResult(callId, output) {
      const index = pending.indexOf(callId);
      if (index >= 0) pending.splice(index, 1);
      enqueue(async () => {
        messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, content: output }] });
        await speakText(output);
      });
    },
    finishInput() {
      const pcm = captured;
      captured = Buffer.alloc(0);
      enqueue(async () => {
        const text = (await options.speech.transcribe(pcm, 16000, controller.signal)).trim();
        if (text) {
          options.handlers.onTranscript('user', text);
          await complete(text);
        }
      });
    },
    close,
  };
}
