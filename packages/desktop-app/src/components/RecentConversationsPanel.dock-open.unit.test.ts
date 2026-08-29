import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.join(__dirname, 'RecentConversationsPanel.tsx'), 'utf8');

describe('RecentConversationsPanel dock identity styling', () => {
  it('derives dock-open state from exact session identity', () => {
    expect(source).toContain('dockChats.some(chat => chat.sessionId === summary.id)');
    expect(source).toContain("'data-open-in-dock': isOpenInDock ? 'true' : undefined");
  });

  it('adds a subtle black hover glow to compact and full rows', () => {
    expect(source.match(/hover:ring-1 hover:ring-black\//g)).toHaveLength(2);
    expect(source.match(/hover:shadow-\[0_0_10px_rgba\(0,0,0,/g)).toHaveLength(2);
  });
});

describe('RecentConversationsPanel task promotion', () => {
  it('defaults chat recents to hiding durable task-linked sessions', () => {
    expect(source).toContain('includeTaskConversations = false');
    expect(source).toContain('isTaskLinkedConversation(entry.summary');
  });
});
