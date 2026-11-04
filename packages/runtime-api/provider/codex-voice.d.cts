export interface CodexVoiceRpc {
  readonly generation: number;
  readonly provider: string;
  request(method: 'thread/realtime/start' | 'thread/realtime/stop', params: Record<string, unknown>): Promise<any>;
  subscribe(listener: (message: { method?: string; params?: any }) => void): () => void;
}
export interface CodexVoiceGateway {
  answerOffer(input: { callId: string; sdp: string; voice: string }): Promise<{ sdp: string }>;
  stop(callId: string): Promise<void>;
}
export function createCodexVoiceGateway(rpc: CodexVoiceRpc, ready: () => boolean, supportedVoices: readonly string[], thread: { getThreadId(): Promise<string> }): {
  gateway: CodexVoiceGateway;
  close(): void;
};

export function supportsCodexVoice(provider: string | null | undefined, nativeAvailable?: boolean): boolean;
export function codexVoicePlanEligible(plan: unknown): boolean;
