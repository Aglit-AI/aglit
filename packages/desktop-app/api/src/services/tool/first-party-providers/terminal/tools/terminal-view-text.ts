/** The terminal state a model needs from p1_terminal view; the full record stays in _meta.result. */
export interface TerminalViewTextState {
  windowId: string;
  workingDirectory?: string | null;
  status?: string;
  processStatus: string;
  isProcessRunning: boolean;
  alternateScreenActive?: boolean;
  terminalTitle?: string | null;
  output: string;
  outputTruncatedForChat?: boolean;
  originalOutputLength?: number;
  isDelta?: boolean;
}

/**
 * Every later model call resends this text, so it carries only what an agent acts on:
 * the terminal, whether a command is still running, where it is, hints and the output.
 * Bookkeeping (event counts, timestamps, session ids) lives in metadata only.
 */
export function formatTerminalViewForModel(state: TerminalViewTextState, hint: string | null): string {
  const running = state.isProcessRunning || state.processStatus === 'running';
  const facts = [`Terminal ${state.windowId}`, running ? 'command running' : 'idle (at prompt)'];
  if (state.status && state.status !== 'active') facts.push(state.status);
  if (state.alternateScreenActive) facts.push('full-screen app');
  const lines = [facts.join(' · ')];
  const location = state.terminalTitle?.trim() || state.workingDirectory?.trim();
  if (location) lines.push(`${state.terminalTitle?.trim() ? 'Title' : 'Working directory'}: ${location}`);
  if (hint) lines.push(hint);
  if (state.outputTruncatedForChat) {
    lines.push(`Output trimmed for chat (${state.originalOutputLength ?? 'more'} characters in the buffer).`);
  }
  lines.push(state.output ? `Output${state.isDelta ? ' since the last view' : ''}:\n${state.output}` : 'No output.');
  return lines.join('\n');
}
