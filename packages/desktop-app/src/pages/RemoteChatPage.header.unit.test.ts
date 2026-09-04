import fs from 'node:fs';
import path from 'node:path';

const remoteChatPageSource = fs.readFileSync(
  path.resolve(__dirname, './RemoteChatPage.tsx'),
  'utf8'
);
const chatDialogSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/dialog/ChatDialog.tsx'),
  'utf8'
);
const sessionLifecycleSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/dialog/useSessionLifecycle.ts'),
  'utf8'
);

describe('remote chat page header', () => {
  it('does not add a session-title row above the timeline on scoped chat routes', () => {
    expect(remoteChatPageSource).not.toContain('showInlineSessionTitle=');
    expect(chatDialogSource).not.toContain('shouldShowInlineSessionTitle');
  });

  it('does not replace a concrete session with the device-connecting bootstrap', () => {
    expect(remoteChatPageSource).toContain('const showBootstrapLoading = Boolean(');
    expect(remoteChatPageSource).toContain('!sessionIdParam &&');
    expect(remoteChatPageSource).toContain(
      'sessionIdParam || hasHostedExistingChatRoute ? \'root-agent\' : null'
    );
  });

  it('keeps the scoped-route header behavior and shared chat controls', () => {
    expect(remoteChatPageSource).toContain('hideHeader={embeddedPanel || Boolean(sessionIdParam)}');
    expect(remoteChatPageSource).toContain('allowSessionActions={true}');
    expect(remoteChatPageSource).toContain('layout="public"');
  });

  it('uses the selected employee for routed chat names and avatars', () => {
    expect(remoteChatPageSource).toContain('employeeName?: string | null;');
    expect(remoteChatPageSource).toContain('const participantName =');
    expect(remoteChatPageSource).toContain(
      "employeeName?.trim() || agent?.name?.trim() || 'Assistant'"
    );
    expect(remoteChatPageSource).toContain(
      'index === 0 ? { ...participant, name: resolvedEmployeeName } : participant'
    );
  });

  it('resolves legacy task metadata before rendering a compact routed chat', () => {
    expect(remoteChatPageSource).toContain('resolveSessionTaskId(conversationRecord) || null');
    expect(remoteChatPageSource).toContain('taskId: existing.taskId?.trim() || taskId');
    expect(remoteChatPageSource).toContain(
      'ticketLabel: existing.ticketLabel?.trim() || ticketLabel'
    );
    expect(remoteChatPageSource).toContain(
      'requestedByEmail: existing.requestedByEmail?.trim() || requestedByEmail'
    );
    expect(remoteChatPageSource).toContain(
      '.updateConversation(normalizedConversation.id, normalizedConversation)'
    );
  });

  it('hydrates hosted concrete chats behind an accessible in-page loading state', () => {
    expect(remoteChatPageSource).toContain('useState<string | null>(initialRouteSessionId)');
    expect(remoteChatPageSource).toContain(
      'new Set(initialRouteSessionId ? [initialRouteSessionId] : [])'
    );
    expect(remoteChatPageSource).toContain('const shouldBlockOnInitialPreload = true;');
    expect(sessionLifecycleSource).toContain(
      'initialSession?.id === targetSessionId && (initialSession.messages?.length ?? 0) > 0'
    );
    expect(sessionLifecycleSource).toContain(
      'initializeSessionFromConversation(matchingInitialSession, { fromServer: true })'
    );
    expect(remoteChatPageSource).not.toContain(
      'if (isRemoteAccessPagePath(pathname)) {\n      setIsInitialSessionSnapshotLoading(false);'
    );
    expect(remoteChatPageSource).toContain('role="status"');
    expect(remoteChatPageSource).toContain('aria-live="polite"');
    expect(remoteChatPageSource).toContain("t('webApp.loadingConversations')");
  });

  it('uses full live-stream hydration polling only while SSE is unavailable', () => {
    expect(chatDialogSource).toContain('activeSessionsConnectionState,');
    expect(chatDialogSource).toContain(
      "if (activeSessionsConnectionState === 'connected') {\n      return;"
    );
    expect(chatDialogSource).toContain('window.setInterval(maybeHydrate, 15_000)');
  });
});
