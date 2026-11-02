export type CodexRequest = (
  method: string,
  params: Record<string, unknown>,
  onLateResult?: (value: any) => void,
) => Promise<any>;
export type CodexTextInput = { type: 'text'; text: string; text_elements: [] };
export function codexTextInput(text: string): CodexTextInput;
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
  }, onLateResult?: (value: any) => void): Promise<any>;
  listSkills(options?: { cwds?: string[]; forceReload?: boolean; perCwdExtraUserRoots?: { cwd:string;extraUserRoots:string[] }[] }): Promise<any>;
  setSkillEnabled(path: string, enabled: boolean): Promise<any>;
  listThreads(options?: Record<string, unknown>): Promise<any>;
  readThread(threadId: string): Promise<any>;
  listTurns(threadId: string, options?: { cursor?: string | null; limit?: number; sortDirection?: 'asc' | 'desc'; itemsView?: 'notLoaded' | 'summary' | 'full' }): Promise<any>;
  listItems(threadId: string, options?: { turnId?: string; cursor?: string | null; limit?: number; sortDirection?: 'asc' | 'desc' }): Promise<any>;
  renameThread(threadId: string, name: string): Promise<any>;
  archiveThread(threadId: string): Promise<any>;
  unarchiveThread(threadId: string): Promise<any>;
  deleteThread(threadId: string): Promise<any>;
  interrupt(threadId: string, turnId: string): Promise<any>;
}
