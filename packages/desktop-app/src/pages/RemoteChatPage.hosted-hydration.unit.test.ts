import fs from 'node:fs';
import path from 'node:path';

describe('RemoteChatPage hosted conversation hydration', () => {
  it('loads the concrete conversation and stream snapshots on hosted remote routes', () => {
    const source = fs.readFileSync(path.join(__dirname, 'RemoteChatPage.tsx'), 'utf8');
    const pollStart = source.indexOf('const pollConversation = async () =>');
    const pollEnd = source.indexOf('// Load agent info from API if not injected', pollStart);
    const pollSource = source.slice(pollStart, pollEnd);

    expect(pollSource).toContain('runtimeApi.getChat(');
    expect(pollSource).toContain('hydrateStreams(normalizedConversation.id');
    expect(pollSource).not.toContain('if (isHostedRemoteRoute)');
  });
});
