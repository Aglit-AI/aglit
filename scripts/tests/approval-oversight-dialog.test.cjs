const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://console.aglit.app',
});
global.window = dom.window;
global.document = dom.window.document;
Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator });
global.HTMLElement = dom.window.HTMLElement;
const React = require('react');
const { render, fireEvent, screen, waitFor, cleanup } = require('@testing-library/react');
test.afterEach(cleanup);
test.after(() => dom.window.close());
function load(file, imports = {}) {
  const source = fs.readFileSync(
    path.resolve(__dirname, '../../packages/desktop-app/src/components', file),
    'utf8'
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  });
  const result = { exports: {} };
  vm.runInThisContext('(function(module,exports,require){' + compiled.outputText + '\n})')(
    result,
    result.exports,
    name => imports[name] ?? require(name)
  );
  return result.exports;
}
const model = load('approvalOversightModel.ts');
const { ApprovalOversightDialog } = load('ApprovalOversightDialog.tsx', {
  './approvalOversightModel': model,
  './Dialog': {
    Dialog: ({ children, isOpen }) =>
      isOpen ? React.createElement('div', { role: 'dialog' }, children) : null,
  },
});
const row = (id, extra = {}) => ({
  kind: 'approval',
  id,
  agentId: 'agent',
  sessionId: 'session',
  deviceId: 'device',
  workspaceId: 'workspace',
  chatPath: '/employees/device/chats/original',
  ticketId: 'AGLI-2600',
  taskName: 'Original task',
  reason: `Original reason ${id}`,
  requestedAt: '2026-10-07T17:00:00Z',
  toolName: 'File',
  canApprove: true,
  canBatchApprove: true,
  ...extra,
});
test('mounted launcher loads the authorized chat page and clears rows when device scope changes', async () => {
  const calls = [];
  const { ApprovalOversightLauncher } = load('ApprovalOversightLauncher.tsx', {
    '../api/runtime-api': {
      runtimeAPI: {
        listApprovalOversight: async (sessionId, agentId, scope) => {
          calls.push({ sessionId, agentId, scope });
          return { items: [row('mounted')] };
        },
        decideApprovalOversight: async current => ({ id: current.id, status: 'approved' }),
      },
    },
    './ApprovalOversightDialog': { ApprovalOversightDialog },
  });
  const view = render(
    React.createElement(ApprovalOversightLauncher, {
      sessions: [{ sessionId: 'session', agentId: 'agent' }],
      deviceId: 'device',
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review pending requests' }));
  await waitFor(() => assert.ok(screen.getByText('Original task')));
  assert.deepEqual(calls, [
    { sessionId: 'session', agentId: 'agent', scope: { deviceId: 'device' } },
  ]);
  assert.ok(screen.getByRole('tab', { name: 'Approvals' }));
  assert.ok(screen.getByRole('tab', { name: 'Clarification Needed' }));
  view.rerender(
    React.createElement(ApprovalOversightLauncher, {
      sessions: [{ sessionId: 'other-session', agentId: 'other-agent' }],
      deviceId: 'other-device',
    })
  );
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
  assert.equal(screen.queryByText('Original task'), null);
});
const props = items => ({
  isOpen: true,
  onClose() {},
  items,
  onRefresh() {},
  onDecision: async current => ({ id: current.id, status: 'approved' }),
});
test('table exposes requested columns, row actions and canonical original link', () => {
  render(React.createElement(ApprovalOversightDialog, props([row('one')])));
  assert.deepEqual(
    screen.getAllByRole('columnheader').map(node => node.textContent),
    ['Task ID', 'Task name', 'Tool reason', 'Action']
  );
  assert.equal(screen.getByRole('link').getAttribute('href'), '/employees/device/chats/original');
  for (const name of ['Approve', 'Reject', 'Details'])
    assert.ok(screen.getByRole('button', { name }));
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  assert.ok(screen.getByText('File'));
});
test('clarification tab preserves exact question and link without approval controls or autoanswer', () => {
  const question = 'Which option?\n  Keep exact wording.';
  const calls = [];
  render(
    React.createElement(ApprovalOversightDialog, {
      ...props([{ ...row('question'), kind: 'clarification', question }]),
      onDecision: async current => {
        calls.push(current.id);
        return { id: current.id, status: 'approved' };
      },
    })
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Clarification Needed' }));
  assert.equal(
    screen.getByRole('tabpanel').querySelector('p.whitespace-pre-wrap').textContent,
    question
  );
  assert.equal(screen.getByRole('link').getAttribute('href'), '/employees/device/chats/original');
  assert.equal(screen.queryByRole('button', { name: 'Approve' }), null);
  assert.deepEqual(calls, []);
});
test('Approve all invokes eligible current-page requests serially and displays partial outcomes', async () => {
  const calls = [];
  const rows = Array.from({ length: 12 }, (_, i) => row(String(i), { canBatchApprove: i !== 1 }));
  let active = 0;
  render(
    React.createElement(ApprovalOversightDialog, {
      ...props(rows),
      onDecision: async current => {
        assert.equal(active, 0);
        active++;
        calls.push(current.id);
        await Promise.resolve();
        active--;
        return {
          id: current.id,
          status:
            current.id === '0' ? 'already_resolved' : current.id === '2' ? 'denied' : 'approved',
        };
      },
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Approve all' }));
  await waitFor(() => assert.deepEqual(calls, ['0', '2', '3', '4', '5', '6', '7', '8', '9']));
  await waitFor(() => assert.ok(screen.getByText('Already resolved')));
  assert.ok(screen.getByText('Denied'));
});
