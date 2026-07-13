import fs from 'node:fs';
import path from 'node:path';

const remoteChatPageSource = fs.readFileSync(path.resolve(__dirname, './RemoteChatPage.tsx'), 'utf8');
const chatDialogSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/dialog/ChatDialog.tsx'),
  'utf8'
);

describe('remote chat page header', () => {
  it('does not add a session-title row above the timeline on scoped chat routes', () => {
    expect(remoteChatPageSource).not.toContain('showInlineSessionTitle=');
    expect(chatDialogSource).not.toContain('shouldShowInlineSessionTitle');
  });

  it('keeps the scoped-route header behavior and shared chat controls', () => {
    expect(remoteChatPageSource).toContain('hideHeader={embeddedPanel || Boolean(sessionIdParam)}');
    expect(remoteChatPageSource).toContain('allowSessionActions={true}');
    expect(remoteChatPageSource).toContain('layout="public"');
  });
});
