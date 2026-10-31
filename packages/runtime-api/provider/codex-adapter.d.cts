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
  }, onLateResult?: (value: any) => void): Promise<any>;
  interrupt(threadId: string, turnId: string): Promise<any>;
}
