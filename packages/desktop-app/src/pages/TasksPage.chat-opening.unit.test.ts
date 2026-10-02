import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

import { isFloatingChatViewport } from '../constants/responsiveLayout';

// Execute the production callback without mounting the board's network effects.
const source = ts.createSourceFile(
  'TasksPage.tsx',
  fs.readFileSync(path.resolve(__dirname, 'TasksPage.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let callback: ts.ArrowFunction | undefined;
function visit(node: ts.Node): void {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(source) === 'handleTaskClick' &&
    node.initializer &&
    ts.isCallExpression(node.initializer)
  ) {
    const candidate = node.initializer.arguments[0];
    if (candidate && ts.isArrowFunction(candidate)) callback = candidate;
  }
  ts.forEachChild(node, visit);
}
visit(source);

const target = {
  sessionId: 'existing-session',
  agentId: 'assigned-agent',
  deviceId: 'assigned-device',
  workspaceId: 'assigned-workspace',
};

function openAt(width: number, height: number, chatTarget = target) {
  if (!callback) throw new Error('Task opening callback is missing');
  const navigate = jest.fn();
  const openMiniChat = jest.fn();
  const setCurrentView = jest.fn();
  const javascript = ts.transpileModule(`(${callback.getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const handler = vm.runInNewContext(javascript, {
    window: { innerWidth: width, innerHeight: height },
    isFloatingChatViewport,
    getSummaryContext: (summary: { sessionContext: unknown }) => summary.sessionContext,
    getSummaryTaskId: () => 'existing-task',
    canonicalTasksById: new Map([
      ['existing-task', { delegatedExecution: { employeeId: 'employee' }, chatTarget }],
    ]),
    employeeDirectory: { employees: [] },
    taskAgentId: 'collection-agent',
    tasksAgentName: 'Miki',
    taskDeviceId: 'collection-device',
    selectedWorkspaceTaskScopeId: 'collection-workspace',
    readTrimmedString: (value: unknown) =>
      typeof value === 'string' && value.trim() ? value.trim() : undefined,
    resolveMiniChatTitle: () => ({ title: 'Existing task', hasExplicitTitle: true }),
    navigateToRemoteScopedChatSession: navigate,
    openMiniChat,
    setCurrentView,
  });
  handler({ id: 'existing-task', title: 'Existing task', sessionContext: {} });
  return { navigate, openMiniChat, setCurrentView };
}

describe('existing task and Recent chats opening', () => {
  it.each([
    [1024, 464], // Recorded short desktop viewport.
    [390, 844], // Mobile portrait.
    [1024, 560], // Dock height boundary.
  ])('opens the same scoped page once at %ix%i', (width, height) => {
    const result = openAt(width, height);
    expect(result.navigate).toHaveBeenCalledTimes(1);
    expect(result.navigate).toHaveBeenCalledWith(target.sessionId, {
      mode: 'text',
      agentId: target.agentId,
      deviceId: target.deviceId,
      workspaceId: target.workspaceId,
    });
    expect(result.openMiniChat).not.toHaveBeenCalled();
    expect(result.setCurrentView).toHaveBeenCalledWith('new-chat');
  });

  it('retains dock opening when the viewport can display it', () => {
    const result = openAt(1024, 561);
    expect(result.openMiniChat).toHaveBeenCalledTimes(1);
    expect(result.openMiniChat).toHaveBeenCalledWith(expect.objectContaining(target));
    expect(result.navigate).not.toHaveBeenCalled();
    expect(result.setCurrentView).not.toHaveBeenCalled();
  });

  it('does not infer a delegated session from the summary when the target is missing', () => {
    const result = openAt(390, 844, { ...target, sessionId: '' });
    expect(result.navigate).not.toHaveBeenCalled();
    expect(result.openMiniChat).not.toHaveBeenCalled();
    expect(result.setCurrentView).not.toHaveBeenCalled();
  });
});
