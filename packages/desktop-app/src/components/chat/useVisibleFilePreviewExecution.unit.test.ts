import type { ToolExecutionRecord } from '@aglit-ai/types';
import fs from 'node:fs';
import path from 'node:path';

import { needsTerminalOrWaitAudit } from './useVisibleFilePreviewExecution';

jest.mock('../../stores/sessionConversationStore', () => ({ useSessionConversationStore: {} }));

describe('compact terminal and wait audit hydration', () => {
  const tool = (values: Partial<ToolExecutionRecord>) => values as ToolExecutionRecord;
  it('restores a terminal whose persisted result is only its reason', () => {
    expect(
      needsTerminalOrWaitAudit(
        tool({ toolName: 'p1_terminal', arguments: {}, result: 'Verify progress check completed' })
      )
    ).toBe(true);
  });
  it('restores a system execution with omitted action arguments', () => {
    expect(
      needsTerminalOrWaitAudit(
        tool({ toolName: 'p1_system', arguments: {}, result: 'Wait finished' })
      )
    ).toBe(true);
  });
  it('keeps complete audited results and typed wait status without fetching', () => {
    expect(
      needsTerminalOrWaitAudit(
        tool({ toolName: 'p1_terminal', fullToolData: { request: {}, response: {} } })
      )
    ).toBe(false);
    expect(
      needsTerminalOrWaitAudit(
        tool({
          toolName: 'p1_system',
          arguments: { action: 'wait' },
          result: { statusLabel: 'Wait finished' },
        })
      )
    ).toBe(false);
  });
});

describe('visible file preview hydration', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, './useVisibleFilePreviewExecution.ts'),
    'utf8'
  );

  it('hydrates omitted file-view results as well as file mutations', () => {
    expect(source).toContain("toolName === 'p1_file_view'");
    expect(source).toContain("toolName === 'p1_file_read'");
    expect(source).toContain("action === 'view'");
    expect(source).toContain("action === 'read'");
  });
});
