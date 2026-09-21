import fs from 'node:fs';
import path from 'node:path';

describe('new chat launch acknowledgement contract', () => {
  const source = fs.readFileSync(path.join(__dirname, 'NewChatPage.tsx'), 'utf8');
  const composerSource = fs.readFileSync(
    path.join(__dirname, '../components/chat/new-chat/NewChatComposer.tsx'),
    'utf8'
  );

  it('opens only after stable-id dispatch acknowledgement', () => {
    expect(source).toContain('const clientMessageId = `remote-new-chat-${input.sessionId}`;');
    expect(source).toContain("dispatchState: 'dispatching'");
    expect(source).toContain('const sendResult = await runtimeAPI.sendMessage(');
    expect(source).toContain('await queuePendingRemoteNewChatLaunch({');
    expect(source).toContain('openLaunchedTextChat(resolvedSessionId, launchAgentId);');
  });

  it('retains only failed dispatches for renderer recovery', () => {
    expect(source).toContain("dispatchState: 'retryable'");
    expect(source).toContain('clearLaunch(input.sessionId)');
  });

  it('clears the controlled and live composer before asynchronous launch work', () => {
    const parentClearIndex = source.indexOf("setDraft('');", source.indexOf('const handleSubmit'));
    const createSessionIndex = source.indexOf('await createSession()', parentClearIndex);
    expect(parentClearIndex).toBeGreaterThan(-1);
    expect(createSessionIndex).toBeGreaterThan(parentClearIndex);

    const domClearIndex = composerSource.indexOf("inputRef.current.textContent = '';");
    const stateClearIndex = composerSource.indexOf("setLiveDraftValue('');", domClearIndex);
    const submitIndex = composerSource.indexOf('onSubmit(liveDraft);', stateClearIndex);
    expect(domClearIndex).toBeGreaterThan(-1);
    expect(stateClearIndex).toBeGreaterThan(domClearIndex);
    expect(submitIndex).toBeGreaterThan(stateClearIndex);
  });
});
