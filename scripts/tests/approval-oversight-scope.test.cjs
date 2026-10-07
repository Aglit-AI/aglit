const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Exercise the actual post-admission middleware block with controlled principals.
// This does not replace HTTP/session/signature integration coverage.
const source = fs.readFileSync(
  path.resolve(
    __dirname,
    '../../packages/desktop-app/api/src/middleware/remote-api-access-security-middleware.ts'
  ),
  'utf8'
);
const start = source.indexOf('const oversightMatch =');
const end = source.indexOf('next();', start) + 'next();'.length;
if (start < 0 || end < start) throw new Error('Middleware block unavailable');
const compiled = ts.transpileModule(
  '(function(input) { const { mode, req, res, normalizedSecurityPath, requestedDeviceId, requestedWorkspaceId, agentId, attentionStorage, assertCanonicalChatScope, getWorkspaceReferenceIdAliases, WORKER_API_KEY_IDENTITY_EMAIL, next } = input; ' +
    source.slice(start, end) +
    ' })',
  {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }
);
const admit = vm.runInThisContext(compiled.outputText);
function fixture(overrides = {}) {
  const calls = [];
  const input = {
    mode: 'remote',
    req: {
      remoteUser: { email: 'Human@Example.test' },
      authorizedSessionEventScope: {
        canAccessAttention: () => {
          calls.push('attention');
          return true;
        },
      },
    },
    res: {
      status(code) {
        this.code = code;
        return this;
      },
      json(body) {
        this.body = body;
      },
    },
    normalizedSecurityPath: '/chats/original/approval-oversight/decision',
    requestedDeviceId: 'device',
    requestedWorkspaceId: 'workspace',
    agentId: 'agent',
    attentionStorage: { userDataPath: '/authorized/storage' },
    assertCanonicalChatScope: () => {
      calls.push('canonical');
    },
    getWorkspaceReferenceIdAliases: id => [id],
    WORKER_API_KEY_IDENTITY_EMAIL: 'worker@example.test',
    next: () => {
      calls.push('next');
    },
    ...overrides,
  };
  return { input, calls };
}
test('missing human or selected scope and synthetic worker principal cannot mint decision scope', () => {
  for (const change of [
    { mode: 'mcp' },
    { requestedDeviceId: undefined },
    { requestedWorkspaceId: undefined },
    { agentId: undefined },
    { req: {} },
    { req: { remoteUser: { email: 'worker@example.test' } } },
  ]) {
    const f = fixture(change);
    admit(f.input);
    assert.equal(f.input.res.code, 403);
    assert.equal(f.input.req.authorizedApprovalOversight, undefined);
    assert.deepEqual(f.calls, []);
  }
});
test('canonical session and attention denial prevent scope minting and handler admission', () => {
  for (const change of [
    { normalizedSecurityPath: '/chats/%ZZ/approval-oversight' },
    {
      assertCanonicalChatScope: () => {
        throw new Error('wrong original workspace');
      },
    },
    {
      req: {
        remoteUser: { email: 'human@example.test' },
        authorizedSessionEventScope: { canAccessAttention: () => false },
      },
    },
  ]) {
    const f = fixture(change);
    admit(f.input);
    assert.equal(f.input.res.code, 403);
    assert.equal(f.input.req.authorizedApprovalOversight, undefined);
    assert.equal(f.calls.includes('next'), false);
  }
});
test('admitted human receives an immutable exact original scope only after both checks', () => {
  const f = fixture();
  admit(f.input);
  assert.deepEqual(f.calls, ['canonical', 'attention', 'next']);
  assert.deepEqual(f.input.req.authorizedApprovalOversight, {
    deviceId: 'device',
    workspaceId: 'workspace',
    agentId: 'agent',
    sessionId: 'original',
    actorEmail: 'human@example.test',
  });
  assert.equal(Object.isFrozen(f.input.req.authorizedApprovalOversight), true);
});
