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
        listApprovalOversightTargets: async () => ({
          success: true,
          summaries: [{ id: 'session', agentId: 'agent' }],
          hasMore: false,
        }),
        listApprovalOversight: async (sessionId, agentId, scope) => {
          calls.push({ sessionId, agentId, scope });
          return { items: [row('mounted')] };
        },
        decideApprovalOversight: async current => ({ id: current.id, status: 'approved' }),
      },
    },
    './approvalOversightModel': model,
    './ApprovalOversightDialog': { ApprovalOversightDialog },
  });
  const view = render(
    React.createElement(ApprovalOversightLauncher, {
      agentId: 'agent',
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
      agentId: 'other-agent',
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
// Adapted from Mike's mounted 51-chat reproduction: discovery must not depend on
// loaded/filtered recents and must never silently stop at the first fifty chats.
test('fifty-first authorized chat is discoverable through a bounded next page with truthful completeness', async () => {
  const pages = [],
    reads = [];
  const { ApprovalOversightLauncher } = load('ApprovalOversightLauncher.tsx', {
    '../api/runtime-api': {
      runtimeAPI: {
        listApprovalOversightTargets: async (deviceId, offset, agentId) => {
          pages.push({ deviceId, offset, agentId });
          return {
            success: true,
            hasMore: offset === 0,
            summaries: Array.from({ length: offset === 0 ? 50 : 1 }, (_, i) => ({
              id: `session-${offset + i}`,
              agentId: 'agent',
            })),
          };
        },
        listApprovalOversight: async sessionId => {
          reads.push(sessionId);
          return { items: sessionId === 'session-50' ? [row('fifty-first', { sessionId })] : [] };
        },
      },
    },
    './approvalOversightModel': model,
    './ApprovalOversightDialog': { ApprovalOversightDialog },
  });
  render(
    React.createElement(ApprovalOversightLauncher, {
      deviceId: 'device',
      agentId: 'agent',
      sessions: [],
    })
  ); // An empty filtered recent-chat host cannot suppress discovery.
  fireEvent.click(screen.getByRole('button', { name: 'Review pending requests' }));
  await waitFor(() => assert.equal(reads.length, 50));
  await waitFor(() => assert.ok(screen.getByText(/50 chats inspected; more authorized chats/)));
  assert.ok(screen.getByText('No pending approvals in inspected chats.'));
  assert.equal(screen.queryByText('No pending approvals.'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect next chats' }));
  await waitFor(() => assert.ok(screen.getByText('Original reason fifty-first')));
  assert.equal(reads.length, 51);
  assert.deepEqual(
    pages.map(page => page.offset),
    [0, 50]
  );
  assert.ok(pages.every(page => page.deviceId === 'device' && page.agentId === 'agent'));
  assert.ok(screen.getByText('51 authorized chats inspected.'));
  assert.equal(screen.queryByRole('button', { name: 'Inspect next chats' }), null);
});
test('denied inventory remains explicitly incomplete after the final page', async () => {
  const { ApprovalOversightLauncher } = load('ApprovalOversightLauncher.tsx', {
    '../api/runtime-api': {
      runtimeAPI: {
        listApprovalOversightTargets: async () => ({
          success: true,
          hasMore: false,
          summaries: [{ id: 'session', agentId: 'agent' }],
        }),
        listApprovalOversight: async () => {
          throw new Error('denied');
        },
      },
    },
    './approvalOversightModel': model,
    './ApprovalOversightDialog': { ApprovalOversightDialog },
  });
  render(React.createElement(ApprovalOversightLauncher, { deviceId: 'device' }));
  fireEvent.click(screen.getByRole('button', { name: 'Review pending requests' }));
  await waitFor(() =>
    assert.ok(screen.getByText(/1 original chat inventories.*1 authorized chats inspected/))
  );
  assert.equal(screen.queryByText('No pending approvals.'), null);
});
test(
  'failed next page keeps inspected rows and retries the original offset',
  { timeout: 10000 },
  async () => {
    const offsets = [];
    let fail = true;
    const { ApprovalOversightLauncher } = load('ApprovalOversightLauncher.tsx', {
      '../api/runtime-api': {
        runtimeAPI: {
          listApprovalOversightTargets: async (_device, offset) => {
            offsets.push(offset);
            if (offset && fail) {
              fail = false;
              throw new Error('unavailable');
            }
            return {
              success: true,
              hasMore: offset === 0,
              summaries: offset === 0 ? [{ id: 'session', agentId: 'agent' }] : [],
            };
          },
          listApprovalOversight: async () => ({ items: [row('kept')] }),
        },
      },
      './approvalOversightModel': model,
      './ApprovalOversightDialog': { ApprovalOversightDialog },
    });
    render(React.createElement(ApprovalOversightLauncher, { deviceId: 'device' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review pending requests' }));
    await waitFor(() => assert.ok(screen.getByText('Original reason kept')));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect next chats' }));
    await waitFor(() =>
      assert.ok(screen.getByText(/Authorized chat page could not be read.*1 chats inspected/))
    );
    assert.ok(screen.getByText('Original reason kept'));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect next chats' }));
    await waitFor(() => assert.ok(!screen.queryByRole('button', { name: 'Inspect next chats' })));
    assert.deepEqual(offsets, [0, 1, 1]);
  }
);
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
