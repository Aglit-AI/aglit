import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { canRenderRemoteAuthenticatedScope } from '../utils/remoteBootstrapFailurePolicy';

// Exercise the real bootstrap fast path without mounting streams/native media.
const source = ts.createSourceFile(
  'useRemoteAppBootstrap.tsx',
  fs.readFileSync(path.join(__dirname, 'useRemoteAppBootstrap.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let fastPath = '';
const visit = (node: ts.Node) => {
  if (ts.isIfStatement(node)) {
    const condition = node.expression.getText(source);
    if (
      condition.includes('effectiveDeviceId') &&
      condition.includes('remoteRuntimeAuthReady') &&
      condition.includes('getRemoteSessionToken()')
    )
      fastPath = node.getText(source);
  }
  ts.forEachChild(node, visit);
};
visit(source);

const reopen = (authenticatedDevice: string, hasCredentials = true) => {
  if (!fastPath) throw new Error('Bootstrap fast path not found');
  let switching = true;
  const context = vm.createContext({
    effectiveDeviceId: 'employee-a',
    isAuthenticated: true,
    remoteRuntimeAuthReady: true,
    getRemoteSessionId: () => (hasCredentials ? 'credential-id' : null),
    getRemoteSessionToken: () => (hasCredentials ? 'credential-token' : null),
    lastAuthenticatedScopeRef: { current: { deviceId: authenticatedDevice } },
    setIsRemoteScopeSwitching: (value: boolean) => {
      switching = value;
    },
    setIsInitializing: jest.fn(),
    setError: jest.fn(),
    setTransientBootstrapError: jest.fn(),
    setShowLoginDialog: jest.fn(),
    setShowTwoFactorPage: jest.fn(),
  });
  const compiled = ts.transpileModule(`(function () { ${fastPath} })();`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInContext(compiled, context);
  return canRenderRemoteAuthenticatedScope({
    isSwitching: switching,
    authorizedShell: true,
    runtimeReady: true,
    authenticated: true,
    optimisticContext: false,
    authorizedUnavailableScope: false,
  });
};

it('reopens an already authorized employee instead of remaining on Loading Aglit', () => {
  expect(reopen('employee-a')).toBe(true);
});
it('cannot clear the loader using another employee or missing session credentials', () => {
  expect(reopen('employee-b')).toBe(false);
  expect(reopen('employee-a', false)).toBe(false);
});
