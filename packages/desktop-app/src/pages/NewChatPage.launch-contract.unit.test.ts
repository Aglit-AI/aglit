import fs from 'node:fs';
import path from 'node:path';

describe('new chat launch acknowledgement contract', () => {
  const source = fs.readFileSync(path.join(__dirname, 'NewChatPage.tsx'), 'utf8');

  it('opens independently from stable-id dispatch acknowledgement', () => {
    expect(source).toContain('const clientMessageId = `remote-new-chat-${input.sessionId}`;');
    expect(source).toContain("dispatchState: 'dispatching'");
    expect(source).toContain('.sendMessage(trimmedMessage, input.agentId, input.sessionId');
    expect(source).not.toContain('await queuePendingRemoteNewChatLaunch({');
    expect(source).toContain('openLaunchedTextChat(resolvedSessionId, launchAgentId);');
  });

  it('retains only failed dispatches for renderer recovery', () => {
    expect(source).toContain("dispatchState: 'retryable'");
    expect(source).toContain('clearLaunch(input.sessionId)');
  });
});
