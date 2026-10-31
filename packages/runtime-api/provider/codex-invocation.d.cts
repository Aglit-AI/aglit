import type { AdapterInvocationContext, InvocationStartPayload, StdoutChunkPayload, StderrChunkPayload, StreamEventResult, ProcessExitResult } from './contracts.cjs';
export interface CodexInvocationPorts {
  randomUUID(): string;
  diagnosticLevel?: string;
  openProviderLog(prompt: string): { write(chunk: string): void; end?(): void; destroy?(): void } | null;
  observeLifecycleHook(hook: unknown): Promise<void>;
  recordProviderEvent(event: unknown): { message: string; severity: string; fingerprint: string } | null;
  recordQuotaFailure(): void;
  replaceGeneratedImageAttachmentLinks(text: string, context: AdapterInvocationContext, startedAt: number): string;
  buildGeneratedImageAssistantResponse(context: AdapterInvocationContext, startedAt: number): string | null;
}
export class CodexInvocationRuntime {
  constructor(context: AdapterInvocationContext, ports: CodexInvocationPorts);
  handleInvocationStart(payload: InvocationStartPayload): void;
  shouldFilterPlainTextLine(line: string): boolean;
  handleStdoutChunk(payload: StdoutChunkPayload): void;
  handleStderrChunk(payload: StderrChunkPayload): void;
  handleInvocationEvent(event: unknown): StreamEventResult | null;
  handleProcessExit(): ProcessExitResult | void;
}
