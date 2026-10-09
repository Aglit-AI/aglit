import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// Execute the real snapshot-read/retry portion of the page with a fake transport.
// Keep identity checks/rendering in the page; this isolates the observed read race.
const source = fs.readFileSync(path.join(__dirname, 'RemoteChatPage.tsx'), 'utf8');
const tree = ts.createSourceFile('RemoteChatPage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let preload: ts.ArrowFunction | undefined;
const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'preloadConversation' && node.initializer && ts.isArrowFunction(node.initializer)) preload = node.initializer;
  ts.forEachChild(node, visit);
};
visit(tree);
if (!preload || !ts.isBlock(preload.body)) throw new Error('Snapshot preload function missing');
const body = preload.body.statements.find(ts.isTryStatement)?.tryBlock;
if (!body) throw new Error('Snapshot preload body missing');
const loopIndex = body.statements.findIndex(ts.isForStatement);
if (loopIndex < 0) throw new Error('Snapshot retry loop missing');
const readBody = body.statements.slice(0, loopIndex + 1).map(statement => statement.getText(tree)).join('\n');
const javascript = ts.transpileModule(`async function readSnapshot() { ${readBody}; return conversation; }`, {compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
const createReader = (getChat: jest.Mock, cancelled = false) => {
  const bindings = {
    getRuntimeAPI: () => ({getChat}),
    logRemoteChatDebug: () => undefined,
    pathname: '/employees/phone/chats/new-session',
    sessionIdParam: 'new-session', sessionAgentId: 'brian', agentId: 'brian', remoteRouteAgentId: 'brian',
    shouldBlockOnInitialPreload: true, includeFullToolDataForAudit: false, isAuditMode: false,
    REMOTE_EXISTING_CHAT_INITIAL_MESSAGE_LIMIT: 20, INITIAL_LATEST_TOOL_EXECUTION_LIMIT: 5,
    remoteRouteDeviceId: 'phone', authenticatedConversationWorkspaceId: 'team', effectiveWorkspaceId: 'team',
    isRemoteAccessPagePath: () => false, cancelled,
  };
  return new Function(...Object.keys(bindings), `${javascript}; return readSnapshot;`)(...Object.values(bindings)) as () => Promise<unknown>;
};
const failure = (status: number) => Object.assign(new Error('Not found'), {status});

describe('shared conversation snapshot availability', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it('loads a new conversation when its first snapshot read returns a plain 404', async () => {
    const conversation = {id:'new-session', agentId:'brian', messages:[{text:'delivered'}]};
    const getChat = jest.fn().mockRejectedValueOnce(failure(404)).mockResolvedValueOnce({conversation});
    const result = createReader(getChat)();
    await jest.runAllTimersAsync();
    await expect(result).resolves.toEqual(conversation);
    expect(getChat).toHaveBeenCalledTimes(2);
    expect(getChat.mock.calls[0]).toEqual(getChat.mock.calls[1]);
  });

  it('surfaces a genuinely missing conversation after the bounded retry budget', async () => {
    const error = failure(404);
    const getChat = jest.fn().mockRejectedValue(error);
    const assertion = expect(createReader(getChat)()).rejects.toBe(error);
    await jest.runAllTimersAsync();
    await assertion;
    expect(getChat).toHaveBeenCalledTimes(8);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([401, 403, 410])('does not retry a %i response', async status => {
    const error = failure(status);
    const getChat = jest.fn().mockRejectedValue(error);
    await expect(createReader(getChat)()).rejects.toBe(error);
    expect(getChat).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not retry after navigation cancels the preload', async () => {
    const error = failure(404);
    const getChat = jest.fn().mockRejectedValue(error);
    await expect(createReader(getChat, true)()).rejects.toBe(error);
    expect(getChat).toHaveBeenCalledTimes(1);
  });
});
