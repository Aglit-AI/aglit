import { describe, expect, it } from '@jest/globals';

import {
  doesExecutionMatchPendingApproval,
  isTaskToolName,
  isTodoToolName,
} from './toolPresentationModel';

const presentation = (resolvedToolId: string) => ({
  resolvedToolId,
  displayName: 'Backend name',
  actionLabel: null,
  appIcon: null,
  appId: null,
});

describe('toolPresentationModel', () => {
  it('detects task and todo tool families used by specialized glyphs', () => {
    expect(isTodoToolName('p1_todo')).toBe(true);
    expect(isTodoToolName('p1_system_add_todos')).toBe(true);
    expect(isTodoToolName('p1_task')).toBe(false);
    expect(isTaskToolName('p1_task_run')).toBe(true);
  });

  it('matches approvals by execution id', () => {
    const execution = {
      id: 'execution-approval-1',
      presentation: presentation('p1_file'),
    } as any;
    const pending = {
      id: 'approval-1',
      status: 'pending',
      tool: { presentation: presentation('p1_browser') },
    } as any;

    expect(doesExecutionMatchPendingApproval(execution, pending)).toBe(true);
  });

  it('matches approvals by canonical resolved tool id', () => {
    const execution = {
      id: 'execution-1',
      toolName: 'legacy_flattened_name',
      presentation: presentation('p1_terminal'),
    } as any;
    const pending = {
      id: 'approval-2',
      status: 'pending',
      tool: {
        name: 'different_legacy_name',
        presentation: presentation('p1_terminal'),
      },
    } as any;

    expect(doesExecutionMatchPendingApproval(execution, pending)).toBe(true);
  });

  it('does not infer approval identity from arguments or legacy tool names', () => {
    const execution = {
      id: 'execution-1',
      toolName: 'p1_custom',
      arguments: { x_aglit_tool_name: 'p1_browser' },
      presentation: presentation('p1_terminal'),
    } as any;
    const pending = {
      id: 'approval-2',
      status: 'pending',
      tool: {
        name: 'p1_terminal',
        arguments: { toolId: 'p1_terminal' },
        presentation: presentation('p1_browser'),
      },
    } as any;

    expect(doesExecutionMatchPendingApproval(execution, pending)).toBe(false);
  });
});
