const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function component(file, deps) {
  const source = readFileSync(join(__dirname, file), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const api = {};
  new Function('require', 'exports', output)(name => deps[name] ||
    (name.startsWith('react') ? require(name) : {}), api);
  return api;
}
const cards = { TaskActivityCard: ({ children }) => children };

test('a failed status refresh cannot present cached handoff progress as current', () => {
  const result = { data: { task: { reassignment: { status: 'pending' } } }, isError: false };
  const { TaskAdmissionBanner } = component('TaskAdmissionBanner.tsx', {
    '@tanstack/react-query': {
      useQueryClient: () => ({ getQueryData: () => result.data }),
      useQuery: () => result, useMutation: () => ({}),
    },
    '../../hooks/useTaskQueryIdentity': { useTaskQueryIdentity: () => ({ ready: true, key: 'test' }) },
    '../../hooks/useChatCardOnScreen': { useChatCardOnScreen: () => true },
    '../../hooks/useTaskScheduleClock': { useTaskScheduleClock: () => 0 },
    '../../hooks/internal/useLiveTaskChanges': { useLiveTaskChanges() {} },
    '../tasks/taskTriggerActivity': { getActiveTaskTriggers: () => [] },
    './taskAdmissionBannerState': { resolveTaskAdmissionBannerState: () => ({ visible: false }) },
    './shared/TaskActivityCard': cards,
  });
  const render = () => renderToStaticMarkup(React.createElement(TaskAdmissionBanner,
    { taskId: 'test', sessionId: 'session', employeeId: 'employee' }));
  assert.match(render(), /Handing off/);
  result.isError = true;
  assert.match(render(), /Unable to confirm/);
  result.isError = false;
  result.data.task.reassignment.status = 'committed';
  assert.match(render(), /Waiting for the receiving computer/);
  result.data.task.reassignment.status = 'completed';
  assert.equal(render(), '');
});

test('empty task receipts stay hidden and complete messages keep their labels', () => {
  const { TaskMessagePreview } = component('tools/response/system/TaskMessagePreview.tsx', {
    '../../../shared/TaskActivityCard': cards,
  });
  const render = taskMessage => renderToStaticMarkup(React.createElement(TaskMessagePreview, { _meta: { taskMessage } }));
  assert.equal(render({}), '');
  assert.doesNotMatch(render({ message: 'Continue' }), /says to/);
  assert.match(render({ senderName: 'Alex', destinationLabel: 'Sam', message: 'Continue' }), /Alex says to Sam: .*Continue/);
});
