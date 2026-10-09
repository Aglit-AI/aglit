import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// Execute the production preload effect while leaving native/stream providers unmounted.
const source = ts.createSourceFile(
  'RemoteChatPage.tsx',
  fs.readFileSync(path.join(__dirname, 'RemoteChatPage.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let callback: ts.Node;
const visit = (node: ts.Node) => {
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(source) === 'useEffect' &&
    node.arguments[0]?.getText(source).includes('const canAdoptRouteHistory')
  )
    callback = node.arguments[0];
  ts.forEachChild(node, visit);
};
visit(source);
const compiled = ts.transpileModule(`module.exports = ${callback!.getText(source)};`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

const createPreload = (freshHistory: boolean, deviceId = 'device-a', audit = false, resolvedDeviceId: string | null = 'device-a') => {
  const conversation = {
    id: 'session',
    agentId: 'agent-a',
    agentName: 'Employee',
    messages: [{ content: 'History' }],
    toolExecutions: [],
    sessionContext: { deviceId },
  };
  const getChat = jest.fn().mockResolvedValue({ conversation });
  const setReady = jest.fn();
  const setLoading = jest.fn();
  const setSnapshot = jest.fn();
  const updateConversation = jest.fn();
  const context = vm.createContext({
    module: { exports: null },
    window,
    console,
    setTimeout,
    sessionIdParam: 'session',
    remoteRouteDeviceId: 'device-a',
    authenticatedScopeAgentId: 'agent-a',
    remoteResolvedContext: resolvedDeviceId ? { deviceId: resolvedDeviceId } : null,
    explicitSessionIdsRef: { current: new Set(['session']) },
    isAuthenticated: true,
    agentId: 'agent-a',
    agent: { id: 'agent-a', name: 'Employee' },
    remoteRouteAgentId: null,
    routeHistory: { conversation, freshHistory },
    consumedRouteHistoryRef: { current: null },
    isAuditMode: audit,
    includeFullToolDataForAudit: false,
    setInitialSessionSnapshot: setSnapshot,
    setIsInitialSessionSnapshotReady: setReady,
    setIsInitialSessionSnapshotLoading: setLoading,
    setInitialSessionLoadError: jest.fn(),
    setHydratedConversationIdentity: jest.fn(),
    useSessionConversationStore: { getState: () => ({ updateConversation }) },
    useWebChatDockStore: { getState: () => ({ chats: [] }) },
    readPageConversation: () => conversation,
    initialSessionSnapshot: conversation,
    buildSessionPlaceholderSnapshot: (
      _id: string,
      _agentId: string,
      _name: string,
      previous: unknown
    ) => previous,
    getRuntimeAPI: () => ({ getChat }),
    logRemoteChatDebug: jest.fn(),
    isRemoteAccessPagePath: () => true,
    normalizeRemoteAgentDisplayName: (name: string) => name,
    REMOTE_EXISTING_CHAT_INITIAL_MESSAGE_LIMIT: 40,
    INITIAL_LATEST_TOOL_EXECUTION_LIMIT: 8,
    t: (key: string) => key,
  });
  vm.runInContext(compiled, context);
  return {
    run: context.module.exports as () => (() => void) | undefined,
    getChat,
    setReady,
    setLoading,
    setSnapshot,
    updateConversation,
  };
};

it('uses the authorized cold-open page without a second history request', () => {
  const preload = createPreload(true);
  preload.run();
  expect(preload.getChat).not.toHaveBeenCalled();
  expect(preload.setReady).toHaveBeenLastCalledWith(true);
  expect(preload.setLoading).toHaveBeenLastCalledWith(false);
  expect(preload.setSnapshot.mock.calls[0][0].messages[0].content).toBe('History');
});

it('does not refetch a fresh authorized page when employee metadata reruns preload', () => {
  const preload = createPreload(true);
  preload.run();
  preload.run();
  expect(preload.getChat).not.toHaveBeenCalled();
  expect(preload.updateConversation).toHaveBeenCalledTimes(1);
  expect(preload.setSnapshot).toHaveBeenCalledTimes(1);
});

it('paints an authorized saved window immediately and refreshes it in the background', async () => {
  const preload = createPreload(false);
  const cleanup = preload.run();
  expect(preload.setReady).toHaveBeenLastCalledWith(true);
  expect(preload.setLoading).toHaveBeenLastCalledWith(false);
  expect(preload.getChat).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  await Promise.resolve();
  cleanup?.();
});

it.each([
  [false, 'device-b', false],
  [true, 'device-a', true],
])(
  'fetches the requested window when the snapshot is mismatched or an audit needs full history',
  async (fresh, device, audit) => {
    const preload = createPreload(fresh, device, audit);
    const cleanup = preload.run();
    expect(preload.setReady).toHaveBeenCalledWith(false);
    expect(preload.getChat).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    cleanup?.();
  }
);

it.each([null, 'device-b'])('shows freshly authorized history before selected employee metadata resolves (%s)', resolvedDeviceId => {
  const preload = createPreload(true, 'device-a', false, resolvedDeviceId);
  preload.run();
  expect(preload.getChat).not.toHaveBeenCalled();
  expect(preload.setSnapshot.mock.calls[0]?.[0].messages[0].content).toBe('History');
  expect(preload.setReady).toHaveBeenLastCalledWith(true);
  expect(preload.setLoading).toHaveBeenLastCalledWith(false);
});

it('keeps a reauthorized cached page visible while metadata refresh waits for the new employee', () => {
  const preload = createPreload(false, 'device-a', false, 'device-b');
  preload.run();
  expect(preload.setSnapshot.mock.calls[0]?.[0].messages[0].content).toBe('History');
  expect(preload.setReady).toHaveBeenLastCalledWith(true);
  expect(preload.setLoading).toHaveBeenLastCalledWith(false);
  expect(preload.getChat).not.toHaveBeenCalled();
});

it('does not expose a receipt for another device while selected metadata is unavailable', () => {
  const preload = createPreload(true, 'device-b', false, null);
  preload.run();
  expect(preload.setSnapshot).not.toHaveBeenCalled();
  expect(preload.setReady).toHaveBeenLastCalledWith(false);
  expect(preload.setLoading).toHaveBeenLastCalledWith(true);
  expect(preload.getChat).not.toHaveBeenCalled();
});
