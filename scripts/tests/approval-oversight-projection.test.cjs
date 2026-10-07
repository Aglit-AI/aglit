const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const source = fs.readFileSync(
  path.resolve(
    __dirname,
    '../../packages/desktop-app/api/src/services/task/approval-oversight-projection.ts'
  ),
  'utf8'
);
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const result = { exports: {} };
vm.runInThisContext('(function(module,exports){' + compiled.outputText + '\n})')(
  result,
  result.exports
);
const { projectApprovalOversight, isOriginalChatPath } = result.exports;
const context = {
  workspaceId: 'workspace',
  deviceId: 'device',
  agentId: 'agent',
  sessionId: 'session',
  ticketId: 'AGLI-2600',
  taskId: 'canonical-task',
  taskName: 'Task',
  chatPath: '/employees/device/chats/canonical-task',
};
const action = (id, extra = {}) => ({
  id,
  type: 'tool',
  status: 'pending',
  agentId: 'agent',
  sessionId: 'session',
  createdAt: new Date('2026-10-07T17:30:00Z'),
  tool: {
    name: 'p1_file',
    presentation: { displayName: 'View File' },
    arguments: { password: 'secret', x_aglit_ai_tool_reason: 'untrusted reason' },
  },
  ...extra,
});
const policy = {
  eligibility: () => ({ canApprove: false, denialReason: 'User hold' }),
  sanitizedReason: () => 'Read the requested document',
};

test('inventory includes only exact pending session records and deduplicates IDs', () => {
  const rows = projectApprovalOversight(
    context,
    [
      action('ok'),
      action('ok'),
      action('other-agent', { agentId: 'other' }),
      action('other-session', { sessionId: 'other' }),
      action('detached', { sessionId: undefined }),
      action('resolved', { status: 'approved' }),
      action('invalid-date', { createdAt: 'invalid' }),
    ],
    policy
  );
  assert.deepEqual(
    rows.map(row => row.id),
    ['ok']
  );
  assert.equal(rows[0].ticketId, 'AGLI-2600');
  assert.equal(rows[0].chatPath, context.chatPath);
});

test('projection preserves backend denial and exposes sanitized fields without raw storage', () => {
  const [row] = projectApprovalOversight(
    { ...context, secret: 'private metadata' },
    [action('one')],
    policy
  );
  assert.equal(row.canApprove, false);
  assert.equal(row.denialReason, 'User hold');
  assert.equal(row.reason, 'Read the requested document');
  assert.equal(row.toolName, 'View File');
  assert.equal(JSON.stringify(row).includes('secret'), false);
  assert.equal('arguments' in row, false);
});

test('manual input keeps its exact original question and never invokes approval policy', () => {
  const question = 'Which account?\n  Keep this original spacing.';
  const rows = projectApprovalOversight(
    context,
    [
      action('question', { type: 'manual', message: question }),
      action('missing', { type: 'manual' }),
    ],
    {
      eligibility: () => {
        throw new Error('must not authorize manual input');
      },
      sanitizedReason: () => {
        throw new Error('must not replace question');
      },
    }
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'clarification');
  assert.equal(rows[0].question, question);
  assert.equal('canApprove' in rows[0], false);
});

test('missing scope and external or ambiguous chat links fail closed', () => {
  for (const chatPath of ['https://evil.test', '//evil.test', '/\\evil.test', '/chat\n', '']) {
    assert.equal(isOriginalChatPath(chatPath), false);
    assert.throws(() => projectApprovalOversight({ ...context, chatPath }, [], policy));
  }
  assert.throws(() => projectApprovalOversight({ ...context, deviceId: '' }, [], policy));
  assert.equal(isOriginalChatPath(context.chatPath), true);
});
