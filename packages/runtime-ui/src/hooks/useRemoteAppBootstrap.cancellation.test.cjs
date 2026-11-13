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
