import fs from 'node:fs';
import path from 'node:path';

describe('RemoteChatPage hosted conversation hydration', () => {
  it('initializes the route session before selecting its pending launch state', () => {
    const source = fs.readFileSync(path.join(__dirname, 'RemoteChatPage.tsx'), 'utf8');
    const sessionStateDeclaration = source.indexOf(
      'const [sessionIdParam, setSessionIdParam] = useState<string | null>(initialRouteSessionId)'
    );
    const pendingLaunchSelector = source.indexOf(
      'state => state.pendingBySessionId[sessionIdParam?.trim()'
    );

    expect(sessionStateDeclaration).toBeGreaterThan(-1);
    expect(pendingLaunchSelector).toBeGreaterThan(sessionStateDeclaration);
  });

  it('loads the concrete conversation on hosted remote routes', () => {
    const source = fs.readFileSync(path.join(__dirname, 'RemoteChatPage.tsx'), 'utf8');
    const preloadStart = source.indexOf('const preloadConversation = async () =>');
    const preloadEnd = source.indexOf('// Load agent info from API if not injected', preloadStart);
    const preloadSource = source.slice(preloadStart, preloadEnd);

    expect(preloadStart).toBeGreaterThan(-1);
    expect(preloadSource).toContain('runtimeApi.getChat(');
    expect(preloadSource).toContain('conversation_identity_mismatch');
    expect(preloadSource).toContain('loadedSessionId !== sessionIdParam.trim()');
    expect(preloadSource).toContain('setInitialSessionSnapshot(normalizedConversation)');
    expect(preloadSource).not.toContain('if (isHostedRemoteRoute)');
  });

  it('surfaces failed history reads instead of replacing them with empty placeholders', () => {
    const source = fs.readFileSync(path.join(__dirname, 'RemoteChatPage.tsx'), 'utf8');
    const failureStart = source.indexOf("console.warn('[RemoteChatDebug] preload:failed', error)");
    const failure = source.slice(failureStart, source.indexOf('} finally {', failureStart));
    expect(failureStart).toBeGreaterThan(-1);
    expect(failure).toContain('setInitialSessionLoadError({');
    expect(failure).toContain('sessionId: sessionIdParam');
    expect(failure).toContain('retainedSnapshot.messages?.length');
    expect(failure).toContain('retainedSnapshot.toolExecutions?.length');
    expect(failure).not.toContain('setInitialSessionSnapshot(preloadSnapshot)');
    expect(source).toContain('initialSessionLoadError?.sessionId === sessionIdParam');
    expect(source).toContain("{visibleError || t('common.error.notFound')}");
  });
});
