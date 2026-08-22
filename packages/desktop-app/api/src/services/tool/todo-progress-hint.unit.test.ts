import {
  DOCUMENTATION_PROGRESS_HINT,
  PROOF_QUALITY_HINT,
  REAL_E2E_COMPLETION_GATE_HINT,
  TODO_PROGRESS_HINT,
  appendTodoProgressHint,
  shouldAttachCompletionHints,
  toolResultHasUnresolvedTodos,
} from './todo-progress-hint';

describe('shouldAttachCompletionHints', () => {
  it('attaches the long hint only on completion-adjacent tools', () => {
    expect(shouldAttachCompletionHints({ toolId: 'p1_todo', action: 'mark_done' })).toBe(true);
    expect(
      shouldAttachCompletionHints({
        toolId: 'p1_todo',
        action: 'view',
        hasUnresolvedTodos: true,
      })
    ).toBe(true);
    expect(shouldAttachCompletionHints({ toolId: 'p1_system', action: 'respond_to_user' })).toBe(
      true
    );
  });

  it('does not attach the long hint to ordinary tool results', () => {
    expect(shouldAttachCompletionHints({ toolId: 'p1_terminal', action: 'query' })).toBe(false);
    expect(shouldAttachCompletionHints({ toolId: 'p1_file', action: 'view' })).toBe(false);
    expect(shouldAttachCompletionHints({ toolId: 'p1_system', action: 'wait' })).toBe(false);
    expect(
      shouldAttachCompletionHints({
        toolId: 'p1_todo',
        action: 'view',
        hasUnresolvedTodos: false,
      })
    ).toBe(false);
  });
});

describe('toolResultHasUnresolvedTodos', () => {
  it('reads unresolved items from the structured todo result', () => {
    expect(
      toolResultHasUnresolvedTodos({
        _meta: {
          result: {
            summary: { allResolved: false, unresolvedItems: [{ id: 'todo-1' }] },
          },
        },
      })
    ).toBe(true);
    expect(
      toolResultHasUnresolvedTodos({
        _meta: {
          result: {
            items: [],
            summary: { allResolved: true, unresolvedItems: [] },
          },
        },
      })
    ).toBe(false);
  });
});

describe('appendTodoProgressHint', () => {
  it('adds the todo progress reminder for the 20 percent branch', () => {
    expect(appendTodoProgressHint(undefined, 0.19, 0.9, 0.9)).toBe(
      `${TODO_PROGRESS_HINT}\n\n${REAL_E2E_COMPLETION_GATE_HINT}\n\n${PROOF_QUALITY_HINT}`
    );
  });

  it('adds the deterministic progress checkpoint with the randomized documentation reminder', () => {
    expect(appendTodoProgressHint(undefined, 0.9, 0.19, 0.9)).toBe(
      `${TODO_PROGRESS_HINT}\n\n${REAL_E2E_COMPLETION_GATE_HINT}\n\n${DOCUMENTATION_PROGRESS_HINT}\n\n${PROOF_QUALITY_HINT}`
    );
    expect(DOCUMENTATION_PROGRESS_HINT).toContain('durable documentation');
    expect(DOCUMENTATION_PROGRESS_HINT).toMatch(/architecture, sequence, or flow diagrams/i);
  });

  it('can append both independent reminders without replacing an existing hint', () => {
    expect(appendTodoProgressHint('Existing hint', 0, 0, 0)).toBe(
      `Existing hint\n\n${TODO_PROGRESS_HINT}\n\n${REAL_E2E_COMPLETION_GATE_HINT}\n\n${DOCUMENTATION_PROGRESS_HINT}\n\n${PROOF_QUALITY_HINT}`
    );
  });

  it('preserves and appends to an existing runtime hint', () => {
    expect(appendTodoProgressHint('Existing hint', 0, 0.9, 0.9)).toBe(
      `Existing hint\n\n${TODO_PROGRESS_HINT}\n\n${REAL_E2E_COMPLETION_GATE_HINT}\n\n${PROOF_QUALITY_HINT}`
    );
  });

  it('always reminds the model to inspect proof and provide a normalized crop', () => {
    expect(appendTodoProgressHint(undefined, 0.9, 0.9, 0.19)).toBe(
      `${TODO_PROGRESS_HINT}\n\n${REAL_E2E_COMPLETION_GATE_HINT}\n\n${PROOF_QUALITY_HINT}`
    );
    expect(PROOF_QUALITY_HINT).toMatch(/black, blank, stale, ambiguous, or unrelated/i);
    expect(PROOF_QUALITY_HINT).toContain('do not use a random terminal snapshot as primary proof');
    expect(PROOF_QUALITY_HINT).toContain('fresh screenshot, live frame, rendered preview');
    expect(PROOF_QUALITY_HINT).toContain('open the exact proof asset');
    expect(PROOF_QUALITY_HINT).toContain('inspect its pixels yourself');
    expect(PROOF_QUALITY_HINT).toContain('notification and Tasks-page thumbnail');
    expect(PROOF_QUALITY_HINT).toContain('prominent, unobscured, and readable when reduced');
    expect(PROOF_QUALITY_HINT).toContain('tiny nested screens');
    expect(PROOF_QUALITY_HINT).toContain('Recapture a clearer finished-state image');
    expect(PROOF_QUALITY_HINT).toContain('proof.boundingBox');
    expect(PROOF_QUALITY_HINT).toContain('proof.imageAssetUri');
  });

  it('always appends proof guidance outside the randomized reminder branches', () => {
    expect(appendTodoProgressHint('Existing hint', 0.2, 0.2, 0.2)).toBe(
      `Existing hint\n\n${TODO_PROGRESS_HINT}\n\n${REAL_E2E_COMPLETION_GATE_HINT}\n\n${PROOF_QUALITY_HINT}`
    );
    expect(appendTodoProgressHint(undefined, 0.9, 0.9, 0.9)).toBe(
      `${TODO_PROGRESS_HINT}\n\n${REAL_E2E_COMPLETION_GATE_HINT}\n\n${PROOF_QUALITY_HINT}`
    );
  });

  it('always keeps failed or unavailable real E2E work open with a precise blocker', () => {
    const hint = appendTodoProgressHint(undefined, 0.9, 0.9, 0.9);

    expect(hint).toContain(REAL_E2E_COMPLETION_GATE_HINT);
    expect(REAL_E2E_COMPLETION_GATE_HINT).toContain('actual product surface');
    expect(REAL_E2E_COMPLETION_GATE_HINT).toContain('real backend/runtime path');
    expect(REAL_E2E_COMPLETION_GATE_HINT).toContain('keep the task and validation todos open');
    expect(REAL_E2E_COMPLETION_GATE_HINT).toContain('precise blocker and failing gate');
  });
});
