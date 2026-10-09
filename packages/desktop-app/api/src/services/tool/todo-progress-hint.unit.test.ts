import { normalizeMcpBusinessOutput } from '../../standalone/mcp-tool-business-output';
import { McpStdioResponseSizeLimiter } from '../../standalone/mcp-stdio-response-size';
import {
  appendTodoProgressHint,
  attachTodoProgressHints,
  isTodoCompletionCheckpoint,
  PROOF_QUALITY_HINT,
  TODO_PROGRESS_HINT,
} from './todo-progress-hint';

describe('todo response reminders', () => {
  it('samples todo and proof reminders independently and preserves other guidance', () => {
    expect(appendTodoProgressHint('Existing guidance', 0.19, 0.9)).toBe(
      `Existing guidance\n\n${TODO_PROGRESS_HINT}`
    );
    expect(appendTodoProgressHint(undefined, 0.9, 0.19)).toBe(PROOF_QUALITY_HINT);
    expect(appendTodoProgressHint('Existing guidance', 0.2, 0.2)).toBe('Existing guidance');
    expect(appendTodoProgressHint(undefined, 0.9, 0.9)).toBeUndefined();
  });

  it('does not duplicate guidance already present', () => {
    const hint = `${TODO_PROGRESS_HINT}\n\n${PROOF_QUALITY_HINT}`;
    expect(appendTodoProgressHint(hint, 0, 0)).toBe(hint);
  });

  it('identifies checklist checkpoints separately from ordinary tool results', () => {
    for (const action of ['add', 'view', 'mark_done']) {
      expect(isTodoCompletionCheckpoint('p1_todo', action)).toBe(true);
    }
    expect(isTodoCompletionCheckpoint('p1_system', 'respond_to_user')).toBe(true);
    expect(isTodoCompletionCheckpoint('p1_file', 'view')).toBe(false);
    expect(isTodoCompletionCheckpoint('p1_system', 'wait')).toBe(false);
  });
});

describe('todo guidance delivery to the model', () => {
  it.each([true, false])(
    'preserves business output and samples only with open todos: %s',
    hasUnresolvedTodos => {
      const result = {
        content: [{ type: 'text', text: 'Actual file contents' }],
        structuredContent: { output: 'Actual file contents' },
        _meta: { x_aglit_ai_hint: 'Keep existing guidance' },
      };
      const hinted = attachTodoProgressHints(
        result as any,
        { toolId: 'p1_file', action: 'view', hasUnresolvedTodos },
        0,
        0
      );
      const visible = normalizeMcpBusinessOutput(hinted as any);
      const text = JSON.stringify(visible.content);
      expect(text).toContain('Actual file contents');
      expect(text).toContain('Keep existing guidance');
      if (hasUnresolvedTodos) {
        expect(text).toContain(TODO_PROGRESS_HINT);
        expect(text).toContain(PROOF_QUALITY_HINT);
      } else {
        expect(hinted).toBe(result);
        expect(text).not.toContain(TODO_PROGRESS_HINT);
        expect(text).not.toContain(PROOF_QUALITY_HINT);
      }
      expect(visible.structuredContent).toBeUndefined();
    }
  );

  it('sends both reminders at checkpoints regardless of random sampling', () => {
    const result = attachTodoProgressHints(
      { content: [] },
      { toolId: 'p1_todo', action: 'add', hasUnresolvedTodos: true },
      0.9,
      0.9
    );
    expect(result._meta?.x_aglit_ai_hint).toBe(`${TODO_PROGRESS_HINT}\n\n${PROOF_QUALITY_HINT}`);
  });

  it('keeps both reminders in model text when a large response is truncated', async () => {
    const result = attachTodoProgressHints(
      { content: [{ type: 'text', text: 'File output '.repeat(5000) }] },
      { toolId: 'p1_file', action: 'view', hasUnresolvedTodos: true },
      0,
      0
    );
    const normalized = normalizeMcpBusinessOutput(result as any);
    const limited = await new McpStdioResponseSizeLimiter().apply(normalized, {
      maxToolResponseSize: 4096,
    });
    const text = JSON.stringify(limited.content);
    expect(text).toContain(TODO_PROGRESS_HINT);
    expect(text).toContain(PROOF_QUALITY_HINT);
  });
});
