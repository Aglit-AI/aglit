import fs from 'node:fs';
import path from 'node:path';

const runtimeApiSource = fs.readFileSync(path.resolve(__dirname, './runtime-api.ts'), 'utf8');
const remoteChatPageSource = fs.readFileSync(
  path.resolve(__dirname, '../pages/RemoteChatPage.tsx'),
  'utf8'
);

describe('persisted chat hydration contract', () => {
  it('keeps explicit agent and workspace scope on getChat requests', () => {
    const methodStart = runtimeApiSource.indexOf('async getChat(');
    const methodEnd = runtimeApiSource.indexOf('async listChats(', methodStart);
    expect(methodStart).toBeGreaterThanOrEqual(0);
    expect(methodEnd).toBeGreaterThan(methodStart);

    const methodSource = runtimeApiSource.slice(methodStart, methodEnd);
    expect(methodSource).toContain('agentId === undefined ? (this.agentId ?? null) : agentId');
    expect(methodSource).toContain("queryParams.set('agentId', normalizedAgentId);");
    expect(methodSource).toContain("queryParams.set('workspaceId', normalizedWorkspaceId);");
  });

  it('uses HTTP only when an explicit desktop direct URL overrides Electron IPC', () => {
    expect(runtimeApiSource).toContain(
      'const desktopDirectUrl = (window as any).__AGLIT_DESKTOP_DIRECT_URL__;'
    );
    expect(runtimeApiSource).toContain('!shouldUseDesktopLocalApiBaseForBrowserRuntime(context)');
  });

  it('hydrates a bounded primary-card timeline plus the latest tool pills', () => {
    expect(remoteChatPageSource).toContain('includeToolExecutions: true');
    expect(remoteChatPageSource).toContain(
      'toolExecutionLimit: isAuditMode ? 50 : INITIAL_LATEST_TOOL_EXECUTION_LIMIT'
    );
    expect(remoteChatPageSource).toContain('so the latest action pill is visible');
  });

  it('coalesces identical in-flight chat reads across mounted surfaces', () => {
    expect(runtimeApiSource).toContain('const chatReadRequests = new Map');
    expect(runtimeApiSource).toContain(
      'return coalesceChatRead(`${this.context}:${scopedPath}`, () =>'
    );
  });

  it('bypasses browser caches when hydrating persisted chat history', () => {
    const methodStart = runtimeApiSource.indexOf('async getChat(');
    const methodEnd = runtimeApiSource.indexOf('async listChats(', methodStart);
    const methodSource = runtimeApiSource.slice(methodStart, methodEnd);

    expect(methodSource).toContain("cache: 'no-store'");
  });

  it('uses the native chat route session on the desktop root path', () => {
    expect(remoteChatPageSource).toContain(
      "remoteRouteView === 'chat' || isRemoteAccessPagePath(window.location.pathname)"
    );
    expect(remoteChatPageSource).toContain(
      '[remoteRouteSessionId, remoteRouteView, rewriteCurrentRemoteUrl]'
    );
  });
});
