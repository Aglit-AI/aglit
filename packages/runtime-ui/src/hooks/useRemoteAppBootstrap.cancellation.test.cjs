const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Execute the production catch boundary with transport failures. The rest of
// the hook's browser/native bootstrap is exercised in the running Console.
const source = readFileSync(`${__dirname}/useRemoteAppBootstrap.tsx`, 'utf8');
const tree = ts.createSourceFile('bootstrap.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let boundary;
function visit(node) {
  if (ts.isCatchClause(node) && node.variableDeclaration?.name.getText(tree) === 'authError') boundary = node.block;
  ts.forEachChild(node, visit);
}
visit(tree);
assert.ok(boundary, 'auth error boundary exists');
const code = ts.transpileModule(`async function recover(authError) ${boundary.getText(tree)}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;

async function recover(error, current) {
  const outcomes = [];
  const context = {
    console: { error() {} },
    isCurrentAuthCheck: () => current,
    isAuthenticationRequiredError: () => false,
    isRemoteClientUpdateRequired: () => false,
    effectiveDeviceId: 'selected-employee-device',
    renderShellForUnavailableSelectedDevice: async (payload, deviceId) => outcomes.push(deviceId),
    Error,
  };
  vm.runInNewContext(code, context);
  await context.recover(error);
  return outcomes;
}

for (const error of [
  Object.assign(new Error('The request was aborted'), { name: 'AbortError' }),
  new Error('Remote request scope changed'),
]) {
  test(`current employee recovers after ${error.message}`, async () => {
    assert.deepEqual(await recover(error, true), ['selected-employee-device']);
  });
  test(`stale employee cannot publish recovery after ${error.message}`, async () => {
    assert.deepEqual(await recover(error, false), []);
  });
}

let enrollmentRestore;
function findEnrollmentRestore(node) {
  if (ts.isIfStatement(node) && node.expression.getText(tree).startsWith(
    'ok && payload?.requiresTwoFactor === true && effectiveDeviceId &&'
  )) enrollmentRestore = node;
  ts.forEachChild(node, findEnrollmentRestore);
}
findEnrollmentRestore(tree);
assert.ok(enrollmentRestore, 'interactive team enrollment restore exists');
const enrollmentRestoreCode = ts.transpileModule(
  'async function restoreEnrollment(payload) { ' + enrollmentRestore.getText(tree) + '; return payload; }',
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }
).outputText;

async function restoreTeamApproval({ covered, refreshed = false, switchAccount = false }) {
  const routing = [];
  const payload = { requiresTwoFactor: true };
  const account = 'owner@example.invalid';
  const context = {
    effectiveDeviceId: 'new-teammate',
    ok: true,
    isNativeRemoteSessionContext: () => false,
    isCurrentAuthCheck: () => true,
    fetchRemoteAuthenticatedAccountEmail: async () => account,
    getRemoteUserEmail: () => account,
    getRemoteSessionClientId: () => 'approved-browser',
    hasRemoteClientEnrollment: (deviceId, email) => {
      assert.equal(deviceId, 'new-teammate');
      assert.equal(email, account);
      return covered;
    },
    refreshRemoteEnrollmentRoster: async (deviceId, email) => {
      assert.equal(deviceId, 'new-teammate');
      assert.equal(email, account);
      routing.push('refresh issuer');
      covered = refreshed;
      if (switchAccount) context.getRemoteUserEmail = () => 'other@example.invalid';
    },
    authenticateRemoteSurface: async ({ deviceId, includeRemoteSessionToken, body }) => {
      assert.equal(deviceId, 'new-teammate');
      assert.equal(body.deviceId, deviceId);
      assert.equal(includeRemoteSessionToken, false);
      assert.equal(body.enrollment, 'signed approval');
      routing.push('verify target');
      return { ok: true, payload: { authenticated: true, requiresTwoFactor: false } };
    },
    runtimeAPI: {
      authenticateAndCommitSecurityBootstrap: async options => {
        assert.equal(options.clientInstanceId, 'approved-browser');
        assert.equal(options.authenticatedEmail, account);
        return { bootstrap: true, payload: await options.request(
          { enrollment: 'signed approval' }, { requestNonce: 'fixture-nonce' }
        ) };
      },
    },
  };
  vm.runInNewContext(enrollmentRestoreCode, context);
  return { routing, result: await context.restoreEnrollment(payload) };
}

test('the device route refreshes a stale team approval before showing another code prompt', async () => {
  const { routing, result } = await restoreTeamApproval({ covered: false, refreshed: true });
  assert.deepEqual(routing, ['refresh issuer', 'verify target']);
  assert.equal(result.requiresTwoFactor, false);
});

test('a covered team device verifies the saved approval directly', async () => {
  const { routing, result } = await restoreTeamApproval({ covered: true });
  assert.deepEqual(routing, ['verify target']);
  assert.equal(result.requiresTwoFactor, false);
});

test('a target still outside the refreshed team roster requires a code', async () => {
  const { routing, result } = await restoreTeamApproval({ covered: false });
  assert.deepEqual(routing, ['refresh issuer']);
  assert.equal(result.requiresTwoFactor, true);
});

test('an account change during roster refresh cannot commit a target session', async () => {
  const { routing, result } = await restoreTeamApproval({ covered: false, refreshed: true, switchAccount: true });
  assert.deepEqual(routing, ['refresh issuer']);
  assert.equal(result, undefined);
});
