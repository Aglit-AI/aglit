import { pickDistinctTaskUpdate, sanitizeTaskPresentationText } from './taskPresentation';

describe('task presentation sanitization', () => {
  it('removes the scheduler execution preamble while preserving the objective', () => {
    expect(
      sanitizeTaskPresentationText(
        'BACKGROUND TASK EXECUTION: This is a scheduled/delegated task run, not a live voice turn. Do not call p1_avatar just to acknowledge the task. Start the requested work directly, keep todos current when useful, and finish with p1_system respond_to_user or request_clarification only if truly blocked. Verify stable MCP transport.'
      )
    ).toBe('Verify stable MCP transport.');
  });

  it('leaves normal user-facing task copy intact', () => {
    expect(sanitizeTaskPresentationText('  Verify the canary  ')).toBe('Verify the canary');
  });

  it('drops truncated scheduler preambles instead of showing internal fragments', () => {
    expect(sanitizeTaskPresentationText('BACKGROUND TASK EXECUTION: This is a...')).toBe('');
  });

  it('removes historical multiline policy blocks while preserving the objective', () => {
    expect(
      sanitizeTaskPresentationText(
        'BACKGROUND TASK EXECUTION: internal\nPROOF RECOVERY: internal\nCLARIFICATION POLICY: internal\n\nVerify stable MCP transport.'
      )
    ).toBe('Verify stable MCP transport.');
  });

  it('does not repeat the task description as an update', () => {
    expect(pickDistinctTaskUpdate('Verify the canary', 'Verify the canary')).toBe('');
    expect(pickDistinctTaskUpdate('Verify the canary', 'Canary passed')).toBe('Canary passed');
  });
});
