import type { AdapterInvocationContext, InvocationStartPayload, StreamEventResult, ProcessExitResult } from './contracts.cjs';
export interface CodexInvocationPorts {
  randomUUID(): string;
  observeLifecycleHook(hook: unknown): Promise<void>;
  completeNativeFinal?(item: { threadId: string; turnId: string; itemId: string; text: string }): Promise<unknown>;
  recordProviderEvent(event: unknown): { message: string; severity: string; fingerprint: string } | null;
  recordQuotaFailure(): void;
  replaceGeneratedImageAttachmentLinks(text: string, context: AdapterInvocationContext, startedAt: number): string;
  buildGeneratedImageAssistantResponse(context: AdapterInvocationContext, startedAt: number): string | null;
}
export class CodexInvocationRuntime {
  constructor(context: AdapterInvocationContext, ports: CodexInvocationPorts);
  handleInvocationStart(payload: InvocationStartPayload): void;
  handleInvocationEvent(event: unknown): StreamEventResult | null;
  handleProcessExit(): ProcessExitResult | void;
}
