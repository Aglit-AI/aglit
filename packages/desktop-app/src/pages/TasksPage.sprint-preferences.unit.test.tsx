import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { fireEvent, render, screen } from '@testing-library/react';

import { TaskSprintFilter } from '../components/tasks/TaskSprintFilter';
import { DEFAULT_TASK_FILTER, readTaskFilterPreferences, taskFilterScopeKey } from '../stores/taskFilterPreference';
import { useTasksSurfaceStore } from '../stores/tasksSurfaceStore';

// Exercise the page's actual identity and event callbacks without starting its network effects.
const source = ts.createSourceFile(
  'TasksPage.tsx',
  fs.readFileSync(path.resolve(__dirname, 'TasksPage.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
function initializer(name: string): ts.Expression {
  let value: ts.Expression | undefined;
  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) value = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (!value) throw new Error(`Missing production initializer: ${name}`);
  return value;
}
let clearFilters: ts.Expression | undefined;
function findClearFilters(node: ts.Node): void {
  if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === 'button' &&
      node.children.some(child => ts.isJsxText(child) && child.text.trim() === 'Clear filters')) {
    const onClick = node.openingElement.attributes.properties.find(
      attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(source) === 'onClick'
    );
    if (onClick && ts.isJsxAttribute(onClick) && onClick.initializer && ts.isJsxExpression(onClick.initializer))
      clearFilters = onClick.initializer.expression;
  }
  ts.forEachChild(node, findClearFilters);
}
findClearFilters(source);
function evaluate(expression: ts.Expression, context: Record<string, unknown>): any {
  return vm.runInNewContext(ts.transpileModule(`(${expression.getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
}
function pageScope(
  user: { email: string } | null,
  remoteAuthenticated = true,
  remoteAccountEmail = ' Remote@Example.com ',
  selectedWorkspaceTaskScopeId = 'workspace-a'
): string | null {
  const context = { user, remoteAuthenticated, remoteAccountEmail, selectedWorkspaceTaskScopeId, taskFilterScopeKey };
  const currentUserEmail = evaluate(initializer('currentUserEmail'), context);
  return evaluate(initializer('filterScopeKey'), { ...context, currentUserEmail });
}
function Harness({ scope }: { scope: string | null }) {
  const filter = useTasksSurfaceStore(state => (scope ? state.filtersByScope[scope] : undefined) ?? DEFAULT_TASK_FILTER);
  return <TaskSprintFilter filter={filter} currentCycleStartDate="2026-09-28"
    availableCycleStartDates={['2026-09-21']}
    onChange={update => useTasksSurfaceStore.getState().setCycleFilter(scope, update)} />;
}
beforeEach(() => {
  sessionStorage.clear();
  useTasksSurfaceStore.setState({ filtersByScope: {} });
});

test('remote user:null can change sprint and cycleless controls, preserving them across views and reload', () => {
  const scope = pageScope(null);
  expect(scope).toBe(taskFilterScopeKey('remote@example.com', 'workspace-a'));
  const view = render(<Harness scope={scope} />);
  fireEvent.click(screen.getByLabelText('Show tasks without a cycle'));
  fireEvent.change(screen.getByLabelText('Filter tasks by cycle'), { target: { value: '2026-09-21' } });
  for (const next of ['list', 'board', 'timeline'] as const) useTasksSurfaceStore.getState().setView(next);
  expect(useTasksSurfaceStore.getState().filtersByScope[scope!]).toEqual({ cycleStartDate: '2026-09-21', includeCycleless: false });
  view.unmount();
  useTasksSurfaceStore.setState({ filtersByScope: readTaskFilterPreferences() });
  render(<Harness scope={pageScope(null)} />);
  expect((screen.getByLabelText('Filter tasks by cycle') as HTMLSelectElement).value).toBe('2026-09-21');
  expect((screen.getByLabelText('Show tasks without a cycle') as HTMLInputElement).checked).toBe(false);
});

test('remote timeline selection and production Clear filters callback update the same scope', () => {
  const filterScopeKey = pageScope(null);
  const context = { filterScopeKey, setCycleFilter: useTasksSurfaceStore.getState().setCycleFilter };
  evaluate(initializer('setSelectedCycleStartDate'), context)('2026-10-05');
  expect(useTasksSurfaceStore.getState().filtersByScope[filterScopeKey!].cycleStartDate).toBe('2026-10-05');
  if (!clearFilters) throw new Error('Missing production Clear filters callback');
  const setSelectedProjectId = jest.fn(), setSelectedTaskTag = jest.fn(), setTaskStatusScope = jest.fn();
  evaluate(clearFilters, { ...context, setSelectedProjectId, setSelectedTaskTag, setTaskStatusScope })();
  expect(useTasksSurfaceStore.getState().filtersByScope[filterScopeKey!]).toEqual({ cycleStartDate: 'all', includeCycleless: true });
  expect(setSelectedProjectId).toHaveBeenCalledWith('all');
  expect(setSelectedTaskTag).toHaveBeenCalledWith('all');
  expect(setTaskStatusScope).toHaveBeenCalledWith('all');
});

test('desktop identity takes precedence over remote bootstrap identity', () => {
  expect(pageScope({ email: ' Desktop@Example.com ' })).toBe(taskFilterScopeKey('desktop@example.com', 'workspace-a'));
});

test('unauthenticated stale remote identity cannot write preferences', () => {
  const scope = pageScope(null, false);
  expect(scope).toBeNull();
  useTasksSurfaceStore.getState().setCycleFilter(scope, { cycleStartDate: 'all' });
  expect(useTasksSurfaceStore.getState().filtersByScope).toEqual({});
});

test('remote preferences remain isolated between authenticated accounts and workspaces', () => {
  const scope = pageScope(null);
  useTasksSurfaceStore.getState().setCycleFilter(scope, { cycleStartDate: 'backlog' });
  for (const other of [pageScope(null, true, 'other@example.com'), pageScope(null, true, 'remote@example.com', 'workspace-b')]) {
    expect(other).not.toBe(scope);
    expect(useTasksSurfaceStore.getState().filtersByScope[other!] ?? DEFAULT_TASK_FILTER).toEqual(DEFAULT_TASK_FILTER);
  }
});
