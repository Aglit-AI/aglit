import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// Exercise the actual HTTP failure branch without booting the UI, Electron or
// network services. Other request behavior remains outside this focused check.
const source = fs.readFileSync(path.join(__dirname, 'runtime-api.ts'), 'utf8');
const ast = ts.createSourceFile('runtime-api.ts', source, ts.ScriptTarget.Latest, true);
let requestFunction: ts.ArrowFunction | undefined;
const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'makeRequest') {
    requestFunction = node.initializer as ts.ArrowFunction;
  }
  ts.forEachChild(node, visit);
};
visit(ast);
const branch = (requestFunction?.body as ts.Block).statements.find(
  node => ts.isIfStatement(node) && node.expression.getText(ast) === 'response.ok'
) as ts.IfStatement;
const code = ts.transpileModule(`(async () => { ${branch.elseStatement!.getText(ast)} })()`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

const runFailure = async (status: number, alreadyRepaired = false) => {
  const repair = jest.fn().mockResolvedValue(true);
  const retry = jest.fn().mockResolvedValue({ success: true });
  const scope = {
    response: { status, ok: false, statusText: 'Unauthorized' },
    parsedBody:
      status === 401
        ? { reason: 'client_key_mismatch', message: 'Encrypted payload could not be decrypted' }
        : { error: 'Encrypted payload could not be decrypted' },
    isRemoteSessionContext: true,
    context: 'remote',
    method: 'POST',
    path: '/remote-access/chats/regression/voice',
    body: {},
    options: {},
    publicAuthRecoveryAttempted: false,
    publicOwnerRecoveryAttempted: false,
    requestSessionId: null,
    remoteDecryptRecoveryAttempted: alreadyRepaired,
    remoteCredentialDriftRecoveryAttempted: true,
    remoteTunnelRetryAttempt: 0,
    remoteTunnelRetryLimit: 0,
    remoteSessionRepairInflight: Promise.resolve(true),
    window: {},
    console: { warn: jest.fn() },
    isPublicAuthPath: () => false,
    isRuntimeRemoteSessionSetupRequiredReason: () => true,
    repairRemoteSessionAuth: repair,
    makeRequest: retry,
    shouldRetryRemoteTunnelFailure: () => false,
    dispatchRemoteSessionAuthRequired: jest.fn(),
    hasRemoteAccessContext: () => false,
    getRemoteSessionId: () => null,
    getRemoteSessionToken: () => null,
  };
  return { result: vm.runInNewContext(code, scope) as Promise<unknown>, repair, retry };
};

describe('HTTP encryption failure during shared recovery', () => {
  it.each([400, 401])('joins repair and retries a rejected request after %i', async status => {
    const { result, repair, retry } = await runFailure(status);
    await expect(result).resolves.toEqual({ success: true });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls[0][5]).toMatchObject({ remoteDecryptRecoveryAttempted: true });
  });
  it('stops after one failed repair instead of looping', async () => {
    const { result, repair, retry } = await runFailure(401, true);
    await expect(result).rejects.toThrow('Encrypted payload could not be decrypted');
    expect(repair).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
  });
});
