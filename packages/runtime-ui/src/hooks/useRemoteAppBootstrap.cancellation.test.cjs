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

const middleware = ts.transpileModule(readFileSync(`${__dirname}/../utils/remoteSurfaceAuthApi.ts`, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;

async function restoreTeamApproval({ covered = true, switchAccount = false, signed = true } = {}) {
  const account = 'owner@example.invalid';
  let currentAccount = account;
  const requests = [];
  const exports = {};
  const mocks = {
    '@aglit-ai/types': { RuntimeApiEndpoint: { AUTHENTICATE: 'auth' } },
    '@aglit-ai/crypto/remote-session-crypto': {},
    '@aglit-ai/public-api-client/browser-native-bootstrap': { isNativeRemoteSessionContext: () => false },
    '../api/scoped-remote-request': { getTeamApprovalKeys: async (deviceId, email) => {
      assert.equal(deviceId, 'new-teammate');
      assert.equal(email, account);
      if (switchAccount) currentAccount = 'other@example.invalid';
      return covered ? { clientInstanceId: 'approved-browser' } : null;
    } },
    './remoteAuthenticatedAccount': { fetchRemoteAuthenticatedAccountEmail: async () => account },
    '../config/api': {
      getRemoteUserEmail: () => currentAccount,
      getRemoteSessionClientId: () => 'unapproved-browser',
      getRemotePublicApiAuthHeaders: () => ({}),
    },
    './remoteWorkspaceAuthParams': { buildRemoteDeviceAuthQuery: ({ deviceId }) => ({ deviceId }) },
    '../api/runtime-api': { runtimeAPI: {
      requestEndpoint: async (endpoint, request) => {
        requests.push({ endpoint, request });
        return { authenticated: true };
      },
      authenticateAndCommitSecurityBootstrap: async options => {
        assert.equal(options.clientInstanceId, 'approved-browser');
        assert.equal(options.authenticatedEmail, account);
        const payload = await options.request({ clientInstanceId: options.clientInstanceId, enrollment: signed ? 'signed approval' : undefined },
          { requestNonce: 'fixture-nonce' });
        return payload ? { bootstrap: {}, payload } : null;
      },
    } },
  };
  vm.runInNewContext(middleware, { exports, require: name => mocks[name] });
  const result = await exports.authenticateRemoteSurfaceSession({
    deviceId: 'new-teammate', isCurrent: () => true, teamApprovalOnly: true,
  });
  return { requests, result };
}

test('shared browser middleware verifies approval on the target with the approved client', async () => {
  const { requests, result } = await restoreTeamApproval();
  assert.equal(result.session.payload.authenticated, true);
  assert.equal(result.authenticatedEmail, 'owner@example.invalid');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].request.query.deviceId, 'new-teammate');
  assert.equal(requests[0].request.body.deviceId, 'new-teammate');
  assert.equal(requests[0].request.body.enrollment, 'signed approval');
  assert.equal(requests[0].request.headers['X-Aglit-Remote-Session'], '');
  assert.equal(requests[0].request.headers['X-Aglit-Client-Instance'], 'approved-browser');
});

for (const options of [{ covered: false }, { switchAccount: true }, { signed: false }]) {
  test(`shared browser middleware cannot bypass the challenge for ${JSON.stringify(options)}`, async () => {
    const { requests, result } = await restoreTeamApproval(options);
    assert.equal(requests.length, 0);
    assert.equal(result?.session ?? null, null);
  });
}
