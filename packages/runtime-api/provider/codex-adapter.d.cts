export type CodexTurnModelOptions = {
  model?: string;
  effort?: import('./codex-config.cjs').CodexReasoningEffort;
};
export type CodexRequest = (
  method: string,
  params: Record<string, unknown>,
  onLateResult?: (value: any) => void,
) => Promise<any>;
export type CodexTextInput = { type: 'text'; text: string; text_elements: [] };
export function codexTextInput(text: string): CodexTextInput;
/** null means the native turn completed before accepting this steer. Other failures are uncertain. */
export function submitCodexFollowUp(harness: Pick<CodexAdapter, 'submit'>,
  input: Parameters<CodexAdapter['submit']>[0]): Promise<any | null>;
export class CodexAdapter {
  constructor(request: CodexRequest);
  openThread(options: {
    threadId?: string | null;
    start: Record<string, unknown>;
    resume?: Record<string, unknown>;
  }): Promise<any>;
  submit(options: {
    threadId: string;
    turnId?: string | null;
    input: unknown[];
    clientUserMessageId?: string;
    additionalContext?: Record<string, unknown>;
  } & CodexTurnModelOptions, onLateResult?: (value: any) => void): Promise<any>;
  listSkills(options?: { cwds?: string[]; forceReload?: boolean; perCwdExtraUserRoots?: { cwd:string;extraUserRoots:string[] }[] }): Promise<any>;
  setSkillEnabled(path: string, enabled: boolean): Promise<any>;
  listThreads(options?: Record<string, unknown>): Promise<any>;
  readThread(threadId: string, options?: { includeTurns?: boolean }): Promise<any>;
  listTurns(threadId: string, options?: { cursor?: string | null; limit?: number; sortDirection?: 'asc' | 'desc'; itemsView?: 'notLoaded' | 'summary' | 'full' }): Promise<any>;
  listItems(threadId: string, options?: { turnId?: string; cursor?: string | null; limit?: number; sortDirection?: 'asc' | 'desc' }): Promise<any>;
  listTimeline(threadId: string, options?: { cursor?: string | null; limit?: number }): Promise<any>;
  renameThread(threadId: string, name: string): Promise<any>;
  archiveThread(threadId: string): Promise<any>;
  unarchiveThread(threadId: string): Promise<any>;
  deleteThread(threadId: string): Promise<any>;
  interrupt(threadId: string, turnId: string): Promise<any>;
}

/** Canonical generated native question contract, shared by every surface. */
export type CodexUserInputRequest = import('@aglit-ai/types').NativeUserInputRequest;
export type CodexUserInputResponse = { answers: import('@aglit-ai/types').NativeUserInputAnswers };
export function resolveCodexUserInput(params: unknown, options: {
  threadId: string; turnId: string; signal: AbortSignal;
  request(request: CodexUserInputRequest, signal: AbortSignal): Promise<CodexUserInputResponse>;
}): Promise<CodexUserInputResponse>;
export function validateCodexUserInputRequest(params: unknown, scope: { threadId: string; turnId: string }): CodexUserInputRequest;
export function validateCodexUserInputResponse(request: CodexUserInputRequest, response: unknown): CodexUserInputResponse;
export function codexUserInputHistory(request: CodexUserInputRequest, answers?: CodexUserInputResponse['answers'],
  resource?: { uri: string; label: string }): {
  role: 'assistant' | 'user'; content: string;
  metadata: { source: string; excludeFromLLM: boolean; nativeUserInputItemId: string;
    nativeThreadId: string; nativeTurnId: string; messageId: string };
};
