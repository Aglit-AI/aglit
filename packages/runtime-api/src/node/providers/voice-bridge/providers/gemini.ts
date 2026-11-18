import WebSocket, { type RawData } from 'ws';
import {
  DELEGATE_INSTRUCTIONS, DELEGATE_TOOL, secret, voiceError,
  type VoiceUpstream, type VoiceUpstreamHandlers,
} from './types';

const frameLimit = 1024 * 1024;
type Pending = { callId: string; name: string };

function textOf(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function field<T>(record: Record<string, unknown>, camel: string, snake: string): T | undefined {
  return (record[camel] ?? record[snake]) as T | undefined;
}

/** Gemini Live. The first frame is setup; audio is PCM16 at 16 kHz in and 24 kHz out. The key stays out of logs. */
export function createGeminiUpstream(options: {
  apiKey: string;
  voice?: string;
  url?: string;
  signal?: AbortSignal;
  handlers: VoiceUpstreamHandlers;
}): VoiceUpstream {
  const apiKey = secret(options.apiKey);
  if (options.signal?.aborted) throw new Error('Voice session closed');
  const endpoint = options.url ??
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' +
    encodeURIComponent(apiKey);
  const socket = new WebSocket(endpoint, { handshakeTimeout: 10000, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false });
  const queue: string[] = [];
  const pending: Pending[] = [];
  const speech: string[] = [];
  let ready = false;
  let closed = false;
  let speechScheduled = false;
  const fail = (error: unknown) => {
    if (closed) return;
    const message = (error instanceof Error ? error.message : 'Voice provider failed')
      .split(apiKey).join('[redacted]').split(encodeURIComponent(apiKey)).join('[redacted]');
    options.handlers.onError(voiceError(new Error(message)));
  };
  const send = (event: unknown) => {
    if (closed) return;
    const raw = JSON.stringify(event);
    if (!ready || socket.readyState !== WebSocket.OPEN) {
      if (queue.reduce((sum, value) => sum + value.length, 0) + raw.length > 4 * 1024 * 1024) {
        fail(new Error('Voice audio queue overflow')); close(); return;
      }
      queue.push(raw); return;
    }
    socket.send(raw);
  };
  const answerTool = (call: Pending, output: string) => {
    send({ toolResponse: { functionResponses: [{ id: call.callId, name: call.name, response: { result: output } }] } });
  };
  const flushSpeech = () => {
    speechScheduled = false;
    const text = speech.join('');
    speech.length = 0;
    if (!text || closed) return;
    const call = pending.shift();
    if (call) answerTool(call, text);
    else send({ realtimeInput: { text: 'EMPLOYEE_SPEECH:\n' + text } });
  };
  const close = () => { if (closed) return; closed = true; socket.terminate(); };
  options.signal?.addEventListener('abort', close, { once: true });
  socket.on('open', () => {
    if (closed) { socket.close(); return; }
    socket.send(JSON.stringify({ setup: {
      model: 'models/gemini-3.8-live',
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voice || 'Kore' } } },
      },
      systemInstruction: { parts: [{ text: DELEGATE_INSTRUCTIONS + ' Text that starts with EMPLOYEE_SPEECH: is employee speech to read verbatim.' }] },
      tools: [{ functionDeclarations: [{
        name: DELEGATE_TOOL.name,
        description: DELEGATE_TOOL.description,
        parameters: {
          type: 'OBJECT',
          properties: { request: { type: 'STRING', description: 'The user request, verbatim.' } },
          required: ['request'],
        },
      }] }],
    } }));
  });
  socket.on('message', data => {
    let event: Record<string, unknown>;
    try { event = JSON.parse(textOf(data)) as Record<string, unknown>; } catch { return; }
    if ('setupComplete' in event || 'setup_complete' in event) {
      ready = true;
      options.handlers.onReady();
      for (const raw of queue.splice(0)) socket.send(raw);
      return;
    }
    const toolCall = field<Record<string, unknown>>(event, 'toolCall', 'tool_call');
    const calls = toolCall ? field<Array<Record<string, unknown>>>(toolCall, 'functionCalls', 'function_calls') : undefined;
    if (Array.isArray(calls)) {
      for (const call of calls) {
        const callId = typeof call.id === 'string' ? call.id : '';
        const name = typeof call.name === 'string' ? call.name : '';
        if (!callId || !name) continue;
        const args = call.args ?? call.arguments;
        pending.push({ callId, name });
        options.handlers.onToolCall({ callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) });
      }
    }
    const serverContent = field<Record<string, unknown>>(event, 'serverContent', 'server_content');
    if (!serverContent) return;
    const turn = field<Record<string, unknown>>(serverContent, 'modelTurn', 'model_turn');
    const parts = turn && Array.isArray(turn.parts) ? turn.parts as Array<Record<string, unknown>> : [];
    for (const part of parts) {
      const inline = field<Record<string, unknown>>(part, 'inlineData', 'inline_data');
      const payload = inline && typeof inline.data === 'string' ? inline.data : '';
      if (payload) options.handlers.onAudio(Buffer.from(payload, 'base64'));
      if (typeof part.text === 'string' && part.text) options.handlers.onTranscript('assistant', part.text);
    }
    if (field<boolean>(serverContent, 'turnComplete', 'turn_complete')) options.handlers.onSpeechEnd?.();
    for (const key of ['inputTranscription', 'outputTranscription'] as const) {
      const transcript = field<Record<string, unknown>>(serverContent, key, key === 'inputTranscription' ? 'input_transcription' : 'output_transcription');
      if (typeof transcript?.text === 'string' && transcript.text)
        options.handlers.onTranscript(key === 'inputTranscription' ? 'user' : 'assistant', transcript.text);
    }
  });
  socket.on('error', error => fail(error));
  socket.on('close', () => { closed = true; options.handlers.onClose(); });
  return {
    inputRate: 16000,
    outputRate: 24000,
    sendPcm(pcm) {
      if (pcm.length > frameLimit) throw new Error('Voice audio frame too large');
      send({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
    },
    sendText(text) { send({ realtimeInput: { text } }); },
    speak(text) {
      speech.push(text);
      if (speechScheduled) return;
      speechScheduled = true;
      queueMicrotask(flushSpeech);
    },
    toolResult(callId, output) {
      const index = pending.findIndex(call => call.callId === callId);
      const call = index >= 0 ? pending.splice(index, 1)[0] : undefined;
      if (call) answerTool(call, output);
    },
    finishInput() { /* Gemini Live detects the end of speech itself. */ },
    close,
  };
}
