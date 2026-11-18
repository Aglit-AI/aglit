import WebSocket, { type RawData } from 'ws';
import {
  DELEGATE_INSTRUCTIONS, DELEGATE_TOOL, bearer, voiceError,
  type VoiceUpstream, type VoiceUpstreamHandlers,
} from './types';

const MODEL = 'grok-voice-latest';
const frameLimit = 1024 * 1024;

type Pending = { callId: string; name: string };

function textOf(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

/** Grok Voice on one WebSocket. Audio is PCM16 at 24 kHz, base64, not a ChatGPT SDP body. */
export function createXaiUpstream(options: {
  authorization: string;
  voice?: string;
  voiceGender?: 'feminine' | 'masculine';
  url?: string;
  signal?: AbortSignal;
  handlers: VoiceUpstreamHandlers;
}): VoiceUpstream {
  const authorization = bearer(options.authorization);
  if (options.voiceGender !== undefined && !['feminine', 'masculine'].includes(options.voiceGender))
    throw new Error('Invalid Grok voice gender');
  const voice = options.voice?.trim() || (options.voiceGender === 'masculine' ? 'rex' : 'eve');
  if (voice.length > 128 || /[\s\x00-\x1f\x7f]/.test(voice)) throw new Error('Invalid Grok voice');
  if (options.signal?.aborted) throw new Error('Voice session closed');
  const socket = new WebSocket(options.url ?? 'wss://api.x.ai/v1/realtime?model=' + MODEL, {
    headers: { authorization },
    handshakeTimeout: 10000,
    maxPayload: 8 * 1024 * 1024,
    perMessageDeflate: false,
  });
  const queue: string[] = [];
  const pending: Pending[] = [];
  const speech: string[] = [];
  let open = false;
  let closed = false;
  let configured = false;
  let speechScheduled = false;
  const fail = (error: unknown) => { if (!closed) options.handlers.onError(voiceError(error)); };
  const send = (event: unknown) => {
    if (closed) return;
    const raw = JSON.stringify(event);
    if (!open || socket.readyState !== WebSocket.OPEN) {
      if (queue.reduce((sum, value) => sum + value.length, 0) + raw.length > 4 * 1024 * 1024) {
        fail(new Error('Voice audio queue overflow')); close(); return;
      }
      queue.push(raw); return;
    }
    socket.send(raw);
  };
  const flushSpeech = () => {
    speechScheduled = false;
    const text = speech.join('');
    speech.length = 0;
    if (!text || closed) return;
    const call = pending.shift();
    if (call) {
      send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.callId, output: text } });
      send({ type: 'response.create' });
      return;
    }
    send({ type: 'conversation.item.create', item: {
      type: 'message', role: 'user',
      content: [{ type: 'input_text', text: 'EMPLOYEE_SPEECH:\n' + text }],
    } });
    send({ type: 'response.create' });
  };
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(configurationDeadline);
    options.signal?.removeEventListener('abort', close);
    queue.length = 0;
    socket.terminate();
  };
  const configurationDeadline = setTimeout(() => {
    fail(new Error('Grok voice configuration timed out')); close();
  }, 10000);
  configurationDeadline.unref();
  options.signal?.addEventListener('abort', close, { once: true });
  socket.on('open', () => {
    if (closed) { socket.close(); return; }
    socket.send(JSON.stringify({
      type: 'session.update',
      session: {
        voice,
        instructions: DELEGATE_INSTRUCTIONS + ' Text that starts with EMPLOYEE_SPEECH: is employee speech: read it verbatim and do not say the marker.',
        turn_detection: { type: 'server_vad' },
        tools: [{ type: 'function', name: DELEGATE_TOOL.name, description: DELEGATE_TOOL.description, parameters: DELEGATE_TOOL.parameters }],
        audio: {
          input: { format: { type: 'audio/pcm', rate: 24000 } },
          output: { format: { type: 'audio/pcm', rate: 24000 } },
        },
      },
    }));
  });
  socket.on('message', data => {
    let event: { type?: unknown; delta?: unknown; call_id?: unknown; name?: unknown; arguments?: unknown;
      transcript?: unknown; session?: { voice?: unknown }; error?: { type?: unknown; code?: unknown } };
    try { event = JSON.parse(textOf(data)); } catch { return; }
    if (event.type === 'session.updated') {
      if (typeof event.session?.voice === 'string' && event.session.voice !== voice) {
        fail(new Error('Grok did not accept the selected voice')); close(); return;
      }
      if (!configured && !closed) {
        configured = true; open = true; clearTimeout(configurationDeadline);
        for (const raw of queue.splice(0)) socket.send(raw);
        options.handlers.onReady();
      }
    }
    else if (event.type === 'response.output_audio.delta' || event.type === 'response.audio.delta') {
      if (typeof event.delta === 'string' && event.delta) options.handlers.onAudio(Buffer.from(event.delta, 'base64'));
    } else if (event.type === 'response.output_audio_transcript.delta' || event.type === 'response.audio_transcript.delta' ||
        event.type === 'response.output_text.delta') {
      if (typeof event.delta === 'string' && event.delta) options.handlers.onTranscript('assistant', event.delta);
    } else if (event.type === 'conversation.item.input_audio_transcription.completed' && typeof event.transcript === 'string')
      options.handlers.onTranscript('user', event.transcript);
    else if (event.type === 'response.function_call_arguments.done' && typeof event.call_id === 'string' && typeof event.name === 'string') {
      const call = { callId: event.call_id, name: event.name, arguments: typeof event.arguments === 'string' ? event.arguments : '' };
      pending.push({ callId: call.callId, name: call.name });
      options.handlers.onToolCall(call);
    } else if (event.type === 'response.done') options.handlers.onSpeechEnd?.();
    else if (event.type === 'error')
      fail(new Error([event.error?.type, event.error?.code].filter(value => typeof value === 'string').join(' ') || 'xAI voice error'));
  });
  socket.on('error', error => fail(error));
  socket.on('close', () => {
    closed = true; clearTimeout(configurationDeadline);
    options.signal?.removeEventListener('abort', close);
    queue.length = 0;
    options.handlers.onClose();
  });
  return {
    inputRate: 24000,
    outputRate: 24000,
    sendPcm(pcm) {
      if (pcm.length > frameLimit) throw new Error('Voice audio frame too large');
      send({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') });
    },
    sendText(text) {
      send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
      send({ type: 'response.create' });
    },
    speak(text) {
      speech.push(text);
      if (speechScheduled) return;
      speechScheduled = true;
      queueMicrotask(flushSpeech);
    },
    toolResult(callId, output) {
      const index = pending.findIndex(call => call.callId === callId);
      if (index >= 0) pending.splice(index, 1);
      send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } });
      send({ type: 'response.create' });
    },
    finishInput() { /* Grok Voice detects the end of speech itself. */ },
    close,
  };
}
