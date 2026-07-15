import fs from 'node:fs';
import path from 'node:path';

const runtimeApiSource = fs.readFileSync(path.resolve(__dirname, './runtime-api.ts'), 'utf8');
const remoteChatPageSource = fs.readFileSync(
  path.resolve(__dirname, '../pages/RemoteChatPage.tsx'),
  'utf8'
);

describe('persisted chat hydration contract', () => {
  it('keeps explicit agent scope on desktop getChat requests', () => {
    const methodStart = runtimeApiSource.indexOf('async getChat(');
    const methodEnd = runtimeApiSource.indexOf('async listChats(', methodStart);
    expect(methodStart).toBeGreaterThanOrEqual(0);
    expect(methodEnd).toBeGreaterThan(methodStart);

    const methodSource = runtimeApiSource.slice(methodStart, methodEnd);
    expect(methodSource).toContain(
      'const normalizedAgentId = normalizeRuntimeAgentId(agentId ?? this.agentId ?? null);'
    );
    expect(methodSource).toContain("queryParams.set('agentId', normalizedAgentId);");
  });

  it('uses HTTP only when an explicit desktop direct URL overrides Electron IPC', () => {
    expect(runtimeApiSource).toContain(
      "const desktopDirectUrl = (window as any).__AGLIT_DESKTOP_DIRECT_URL__;"
    );
    expect(runtimeApiSource).toContain('!shouldUseDesktopLocalApiBaseForBrowserRuntime(context)');
  });

  it('hydrates persisted tool executions during preload and polling', () => {
    const matches = remoteChatPageSource.match(/includeToolExecutions:\s*true/g) ?? [];
    expect(matches).toHaveLength(2);
    expect(remoteChatPageSource).not.toContain('includeToolExecutions: false');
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
