import fs from 'node:fs';
import path from 'node:path';

const newChatPageSource = fs.readFileSync(path.resolve(__dirname, './NewChatPage.tsx'), 'utf8');
const remoteChatPageSource = fs.readFileSync(
  path.resolve(__dirname, './RemoteChatPage.tsx'),
  'utf8'
);
const indexCss = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');

describe('full-page chat and stream continuity', () => {
  it('keeps one concrete chat and WebRTC surface mounted across presentation changes', () => {
    expect(newChatPageSource).not.toContain('activeChatSessionId && !fullscreenLiveStreamId ? (');
    expect(newChatPageSource).toContain(
      'activeChatSessionId && shouldShowConcreteChatRuntimeLoading ? ('
    );
    expect(newChatPageSource).toContain("rightChatPanelOpen ? 'is-chat-open' : ''");
    expect(newChatPageSource).not.toContain(
      "activeChatSessionId && !fullscreenLiveStreamId ? 'is-chat-only' : ''"
    );
    expect(newChatPageSource).toContain('key={activeChatSessionId}');
    expect(newChatPageSource).toContain('embeddedPanel={true}');
    expect(newChatPageSource.match(/<RemoteChatPage/g) ?? []).toHaveLength(1);
    expect(newChatPageSource).toContain('mountedConcreteChatRuntimeSessionRef.current');
  });

  it('hides chat-only stream presentation without removing its media subtree', () => {
    expect(indexCss).toContain(
      '.aglit-new-chat-desktop-frame.is-chat-only .aglit-new-chat-stream-stage'
    );
    expect(indexCss).toContain('visibility: hidden');
    expect(indexCss).toContain('.aglit-new-chat-desktop-frame.is-chat-only .aglit-new-chat-drawer');
    expect(indexCss).toContain('width: 100%');
  });

  it('keys a concrete ChatDialog by session instead of the transient route surface', () => {
    expect(remoteChatPageSource).toContain('const remoteChatDialogKey = sessionIdParam');
    expect(remoteChatPageSource).not.toContain(
      'const remoteChatDialogKey = isRemoteWorkspaceStreamSurface'
    );
  });
});
