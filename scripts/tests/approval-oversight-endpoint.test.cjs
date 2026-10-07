const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
function load(relative, imports = {}) {
  const compiled = ts.transpileModule(
    fs.readFileSync(path.resolve(__dirname, '../..', relative), 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }
  );
  const result = { exports: {} };
  vm.runInThisContext('(function(module,exports,require){' + compiled.outputText + '\n})')(
    result,
    result.exports,
    name => imports[name] ?? require(name)
  );
  return result.exports;
}
const projection = load(
  'packages/desktop-app/api/src/services/task/approval-oversight-projection.ts'
);
const { createApprovalOversightHandlers } = load(
  'packages/desktop-app/api/src/routers/approval-oversight-handler.ts',
  {
    '../services/task/approval-oversight-projection': projection,
  }
);
const scope = {
  workspaceId: 'workspace',
  deviceId: 'device',
  agentId: 'agent',
  sessionId: 'session',
  actorEmail: 'requester@example.test',
};
const context = { ...scope, chatPath: '/employees/device/chats/task', ticketId: 'AGLI-2600' };
const row = {
  id: 'request',
  agentId: 'agent',
  sessionId: 'session',
  type: 'tool',
  status: 'pending',
  createdAt: new Date('2026-10-07T17:00:00Z'),
  riskScore: 40,
  tool: { name: 'p1_file', presentation: { displayName: 'File' }, arguments: { action: 'view' } },
};
function originalChatReader(conversation, task = null) {
  // Execute the actual router reader, rather than reconstructing its actor logic.
  const source = ts.createSourceFile(
    'router.ts',
    fs.readFileSync(
      path.resolve(__dirname, '../../packages/desktop-app/api/src/routers/chats-router.ts'),
      'utf8'
    ),
    ts.ScriptTarget.Latest,
    true
  );
  let reader;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'readOversight')
      reader = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(reader);
  const compiled = ts.transpileModule('module.exports = ' + reader.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const module = { exports: {} };
  vm.runInNewContext(compiled.outputText, {
    module,
    Date,
    toolApprovalService: {
      ensureStorageLoaded: async () => {},
      listPendingApprovalsForSession: () => [
        {
          id: row.id,
          agentId: scope.agentId,
          sessionId: scope.sessionId,
          pausedType: 'tool',
          status: 'pending',
          requestedAt: row.createdAt.getTime(),
          toolName: 'p1_file',
          riskScore: 40,
          presentation: { displayName: 'File' },
          arguments: { action: 'view', x_aglit_ai_tool_reason: 'Read original file' },
        },
      ],
    },
    chatHistoryService: { getConversationById: async () => conversation },
    taskService: { getTask: async () => task },
    wasSessionUserCancelled: () => false,
  });
  return module.exports;
}
function fixture(extra = {}) {
  const state = { context, actions: [{ ...row }], hold: false, requesterEmail: scope.actorEmail };
  const calls = [];
  const handlers = createApprovalOversightHandlers({
    read: async () => {
      calls.push('read');
      return state;
    },
    audit: async () => {
      calls.push('audit');
    },
    confirm: async () => {
      calls.push('confirm');
      return true;
    },
    decide: async () => {
      calls.push('native');
      return true;
    },
    ...extra,
  });
  const req = {
    params: { sessionId: 'session' },
    body: { id: 'request', action: 'approve' },
    authorizedApprovalOversight: scope,
  };
  const res = {
    code: 200,
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  return { handlers, state, calls, req, res };
}
test('missing or mismatched authenticated scope exposes no inventory and causes no source read', async () => {
  for (const authorizedApprovalOversight of [undefined, { ...scope, sessionId: 'other' }]) {
    const f = fixture();
    f.req.authorizedApprovalOversight = authorizedApprovalOversight;
    await f.handlers.inventory(f.req, f.res);
    assert.equal(f.res.code, 403);
    assert.deepEqual(f.calls, []);
    await f.handlers.decision(f.req, f.res);
    assert.equal(f.res.code, 403);
    assert.deepEqual(f.calls, []);
  }
});
test('unknown decision inputs and blanket bypass fields fail before effects', async () => {
  const f = fixture();
  f.req.body.skipTouchId = true;
  await f.handlers.decision(f.req, f.res);
  assert.equal(f.res.code, 400);
  assert.deepEqual(f.calls, []);
});
test('peer actor, hold, and manual question cannot consume a request', async () => {
  for (const change of [
    { requesterEmail: 'peer@example.test' },
    { hold: true },
    { actions: [{ ...row, type: 'manual', message: 'Original question?' }] },
  ]) {
    const f = fixture();
    Object.assign(f.state, change);
    await f.handlers.decision(f.req, f.res);
    assert.equal(f.res.body.status, 'denied');
    assert.deepEqual(f.calls, ['read']);
  }
});
test('ordinary chat uses its canonical requester, preserves native decisions, and denies absent/peer identity', async () => {
  for (const requester of [scope.actorEmail.toUpperCase(), 'peer@example.test', undefined]) {
    const f = fixture({
      read: originalChatReader({
        agentId: 'agent',
        sessionContext: {
          requestedByEmail: requester,
        },
      }),
    });
    await f.handlers.inventory(f.req, f.res);
    assert.equal(f.res.body.items[0].canApprove, requester === scope.actorEmail.toUpperCase());
    await f.handlers.decision(f.req, f.res);
    assert.equal(
      f.res.body.status,
      requester === scope.actorEmail.toUpperCase() ? 'approved' : 'denied'
    );
    assert.deepEqual(
      f.calls,
      requester === scope.actorEmail.toUpperCase() ? ['audit', 'confirm', 'native'] : []
    );
  }
});
test('linked task remains authoritative and an unavailable task cannot fall back to the chat requester', async () => {
  const conversation = {
    agentId: 'agent',
    taskId: 'task',
    sessionContext: { requestedByEmail: scope.actorEmail },
  };
  const f = fixture({
    read: originalChatReader(conversation, {
      id: 'task',
      source: 'workspace:workspace',
      status: 'active',
      requestedByEmail: 'peer@example.test',
    }),
  });
  await f.handlers.decision(f.req, f.res);
  assert.equal(f.res.body.status, 'denied');
  assert.deepEqual(f.calls, []);
  const missing = fixture({ read: originalChatReader(conversation) });
  await missing.handlers.inventory(missing.req, missing.res);
  assert.equal(missing.res.code, 403);
  await missing.handlers.decision(missing.req, missing.res);
  assert.equal(missing.res.body.status, 'failed');
  assert.deepEqual(missing.calls, []);
});
test('ordinary-chat requester drift during audit is denied before native confirmation', async () => {
  const conversation = { agentId: 'agent', sessionContext: { requestedByEmail: scope.actorEmail } };
  const f = fixture({
    read: originalChatReader(conversation),
    audit: async () => {
      conversation.sessionContext.requestedByEmail = 'peer@example.test';
    },
  });
  await f.handlers.decision(f.req, f.res);
  assert.equal(f.res.body.status, 'denied');
  assert.deepEqual(f.calls, []);
});
test('stale requests report resolved and a hold arriving during audit is rechecked', async () => {
  const stale = fixture();
  stale.state.actions = [];
  await stale.handlers.decision(stale.req, stale.res);
  assert.equal(stale.res.body.status, 'already_resolved');
  assert.deepEqual(stale.calls, ['read']);
  let f;
  f = fixture({
    audit: async () => {
      f.calls.push('audit');
      f.state.hold = true;
    },
  });
  await f.handlers.decision(f.req, f.res);
  assert.equal(f.res.body.status, 'denied');
  assert.deepEqual(f.calls, ['read', 'audit', 'read']);
});
test('scope changes and failed audits never dispatch native decisions', async () => {
  let f;
  f = fixture({
    audit: async () => {
      f.state.context = { ...context, deviceId: 'other' };
    },
  });
  await f.handlers.decision(f.req, f.res);
  assert.equal(f.res.body.status, 'failed');
  assert.equal(f.calls.includes('native'), false);
  const failed = fixture({
    audit: async () => {
      throw new Error('disk failed');
    },
  });
  await failed.handlers.decision(failed.req, failed.res);
  assert.equal(failed.res.body.status, 'failed');
  assert.equal(failed.calls.includes('native'), false);
});
test('individual native outcomes are audited first and unresolved execution is never success', async () => {
  const f = fixture();
  await f.handlers.decision(f.req, f.res);
  assert.equal(f.res.body.status, 'approved');
  assert.deepEqual(f.calls, ['read', 'audit', 'read', 'confirm', 'read', 'native']);
  const failed = fixture({ decide: async () => false });
  await failed.handlers.decision(failed.req, failed.res);
  assert.equal(failed.res.body.status, 'failed');
});
test('denied confirmation and a hold during confirmation preserve the original pending request', async () => {
  let denied;
  denied = fixture({
    confirm: async () => {
      denied.calls.push('confirm');
      return false;
    },
  });
  await denied.handlers.decision(denied.req, denied.res);
  assert.equal(denied.res.body.status, 'denied');
  assert.deepEqual(denied.calls, ['read', 'audit', 'read', 'confirm']);
  assert.equal(denied.state.actions[0].status, 'pending');
  let held;
  held = fixture({
    confirm: async () => {
      held.calls.push('confirm');
      held.state.hold = true;
      return true;
    },
  });
  await held.handlers.decision(held.req, held.res);
  assert.equal(held.res.body.status, 'denied');
  assert.deepEqual(held.calls, ['read', 'audit', 'read', 'confirm', 'read']);
  assert.equal(held.state.actions[0].status, 'pending');
});
test('a replaced request during audit is denied before native confirmation', async () => {
  let f;
  f = fixture({
    audit: async () => {
      f.calls.push('audit');
      f.state.actions = [{ ...row, createdAt: new Date('2026-10-07T18:00:00Z') }];
    },
  });
  await f.handlers.decision(f.req, f.res);
  assert.equal(f.res.body.status, 'denied');
  assert.deepEqual(f.calls, ['read', 'audit', 'read']);
});
test('high-risk, unknown and non-file requests stay individual; questions retain original text', async () => {
  const f = fixture();
  f.state.actions = [
    { ...row },
    { ...row, id: 'high', riskScore: 90 },
    { ...row, id: 'unknown', riskScore: undefined },
    { ...row, id: 'terminal', tool: { ...row.tool, name: 'p1_terminal' } },
    { ...row, id: 'question', type: 'manual', message: 'Original question?\n  Unchanged.' },
  ];
  await f.handlers.inventory(f.req, f.res);
  assert.deepEqual(
    f.res.body.items.slice(0, 4).map(item => item.canBatchApprove),
    [true, false, false, false]
  );
  assert.equal(f.res.body.items[4].question, 'Original question?\n  Unchanged.');
});
