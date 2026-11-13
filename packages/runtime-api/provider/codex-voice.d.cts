export interface CodexVoiceRpc {
  readonly generation: number;
  readonly provider: string;
  request(method: 'thread/read' | 'thread/turns/list' | 'thread/realtime/start' | 'thread/realtime/stop', params: Record<string, unknown>): Promise<any>;
  subscribe(listener: (message: { method?: string; params?: any }) => void): () => void;
}
export interface CodexVoiceGateway {
  answerOffer(input: { callId: string; sdp: string; voice: string }): Promise<{ sdp: string }>;
  stop(callId: string): Promise<void>;
}
export function createCodexVoiceGateway(rpc: CodexVoiceRpc, ready: () => boolean, supportedVoices: readonly string[], thread: {
  getThreadId(): Promise<string>;
  voiceInstructions?: string;
  onTiming?: (stage: string, elapsedMs: number) => void;
}): {
  gateway: CodexVoiceGateway;
  close(): void;
};

export function supportsCodexVoice(provider: string | null | undefined, nativeAvailable?: boolean): boolean;
export function codexVoicePlanEligible(plan: unknown): boolean;
export type CodexVoiceTranscript = { id: string; role: 'user' | 'assistant'; text: string; realtimeSessionId: string; finalized?: boolean; source?: 'native_voice_error' };
export function createCodexVoiceTranscript(threadId: string, callId: string,
  publish: (message: CodexVoiceTranscript) => Promise<void>, options?: { stream?: boolean }
): (message: { method?: string; params?: any }) => Promise<void> | undefined;
export function codexVoiceMessage(threadId: string, transcript: CodexVoiceTranscript, timestamp?: Date | string): import('@aglit-ai/types').SessionMessage;
export function codexVoiceFailureMessage(message?: string): string;

export function codexVoiceWireName(voice: string): string;
export function grokVoiceFromCodexWire(voice: string): string | undefined;
