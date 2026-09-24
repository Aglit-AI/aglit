import {
  getTodoActionFromToolIdentifier,
  normalizeTodoAction,
  resolveTodoAction,
  todoActionLabel,
} from './todoActions';

describe('todoActions', () => {
  it('normalizes todo action aliases to canonical values', () => {
    expect(normalizeTodoAction('add')).toBe('add');
    expect(normalizeTodoAction('add_items')).toBe('add');
    expect(normalizeTodoAction('complete')).toBe('mark_done');
    expect(normalizeTodoAction('view')).toBe('view');
  });

  it('resolves todo action from tool identifier suffix when args are missing', () => {
    expect(getTodoActionFromToolIdentifier('p1_todo_add_items')).toBe('add');
    expect(getTodoActionFromToolIdentifier('p1_todo_mark_done')).toBe('mark_done');
    expect(getTodoActionFromToolIdentifier('p1_todo_view')).toBe('view');
    expect(resolveTodoAction({}, 'mcp__aglit__p1_todo__mark_done')).toBe('mark_done');
  });

  it('prefers action from args over tool id suffix', () => {
    expect(resolveTodoAction({ action: 'add_items' }, 'p1_todo_view')).toBe('add');
  });

  it('returns consistent labels for canonical actions', () => {
    expect(todoActionLabel('add')).toBe('Add Todos');
    expect(todoActionLabel('view')).toBe('View Todos');
    expect(todoActionLabel('mark_done')).toBe('Mark Todo Done');
  });
});
