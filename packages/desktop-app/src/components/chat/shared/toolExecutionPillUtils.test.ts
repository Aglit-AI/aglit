import type { ToolExecutionRecord } from '@aglit-ai/types';

import { shouldHideToolExecutionPill } from './toolExecutionPillUtils';

const makeTool = (
  toolName: string,
  action?: string
): ToolExecutionRecord =>
  ({
    toolName,
    toolId: toolName,
    arguments: action ? { action } : {},
  }) as ToolExecutionRecord;

describe('shouldHideToolExecutionPill', () => {
  it('hides the schema lookup system action pill', () => {
    expect(shouldHideToolExecutionPill(makeTool('p1_system', 'view_action_input_schema'))).toBe(
      true
    );
  });

  it('hides the custom-tool describe pill', () => {
    expect(shouldHideToolExecutionPill(makeTool('p1_custom', 'describe'))).toBe(true);
  });

  it('hides the set chat title system pill', () => {
    expect(shouldHideToolExecutionPill(makeTool('p1_system', 'set_chat_title'))).toBe(true);
  });

  it('hides the memory search pill', () => {
    expect(shouldHideToolExecutionPill(makeTool('p1_memory', 'search'))).toBe(true);
  });

  it('does not hide ordinary visible tool pills', () => {
    expect(shouldHideToolExecutionPill(makeTool('p1_file', 'view'))).toBe(false);
  });
});
