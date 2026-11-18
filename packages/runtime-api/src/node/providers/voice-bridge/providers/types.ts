/** Codex keeps this tool. The voice model must not answer the request itself. */
export const DELEGATE_TOOL = {
  name: 'delegate_to_employee',
  description: 'Hand the user request to the Aglit employee. Do not answer it yourself.',
  parameters: {
    type: 'object',
    properties: {
      request: { type: 'string', description: 'The user request, verbatim.' },
    },
    required: ['request'],
  },
} as const;

export const DELEGATE_INSTRUCTIONS = 'You are the voice of an Aglit employee. ' +
  'Delegate every user request by calling delegate_to_employee with the request verbatim. ' +
  'Do not answer the request yourself. When a tool result arrives, read it aloud verbatim and add nothing else.';

export type VoiceToolCall = { callId: string; name: string; arguments: string };

export type VoiceUpstreamHandlers = {
  onAudio(pcm: Buffer): void;
  onTranscript(role: 'user' | 'assistant', text: string): void;
  onToolCall(call: VoiceToolCall): void;
  onReady(): void;
  /** All audio for the current utterance has been delivered. */
  onSpeechEnd?(): void;
  onError(error: Error): void;
  onClose(): void;
};

/** PCM in and out. The Codex peer, when one exists, is the only caller of sendPcm. */
export type VoiceUpstream = {
  readonly inputRate: number;
  readonly outputRate: number;
  sendPcm(pcm: Buffer): void;
  sendText(text: string): void;
  /** Employee speech the harness wants read aloud. */
  speak(text: string): void;
  toolResult(callId: string, output: string): void;
  finishInput(): void;
  close(): void;
};

export function bearer(authorization: string): string {
  const value = authorization.trim();
  if (!value || /[\r\n\0]/.test(value) || /\s/.test(value.replace(/^Bearer\s+/i, '')))
    throw new Error('Invalid voice credential');
  return /^Bearer\s+/i.test(value) ? value : 'Bearer ' + value;
}

export function secret(value: string): string {
  const token = value.trim();
  if (!token || /[\r\n\0\s]/.test(token)) throw new Error('Invalid voice credential');
  return token;
}

/** Drop anything that could be a bearer token or a JWT before it reaches a log. */
export function redact(value: string): string {
  return value.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/eyJ[A-Za-z0-9_-]{8,}/g, '[redacted]').slice(0, 300);
}

export function voiceError(error: unknown): Error {
  const message = error instanceof Error ? error.message : 'Voice provider failed';
  return new Error(redact(message));
}
