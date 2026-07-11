import {
  TODO_PROGRESS_HINT,
  appendTodoProgressHint,
} from './todo-progress-hint';

describe('appendTodoProgressHint', () => {
  it('adds the todo progress reminder for the 20 percent branch', () => {
    expect(appendTodoProgressHint(undefined, 0.19)).toBe(TODO_PROGRESS_HINT);
    expect(TODO_PROGRESS_HINT).toContain('update the relevant documentation');
    expect(TODO_PROGRESS_HINT).toContain('sequence diagrams');
  });

  it('preserves and appends to an existing runtime hint', () => {
    expect(appendTodoProgressHint('Existing hint', 0)).toBe(
      `Existing hint\n\n${TODO_PROGRESS_HINT}`
    );
  });

  it('leaves existing metadata unchanged outside the reminder branch', () => {
    expect(appendTodoProgressHint('Existing hint', 0.2)).toBe('Existing hint');
    expect(appendTodoProgressHint(undefined, 0.9)).toBeUndefined();
  });
});
