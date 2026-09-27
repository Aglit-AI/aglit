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
  it('keeps durable task-linked sessions visible in recents', () => {
    expect(source).toContain('includeTaskConversations = true');
    expect(source).toContain('isTaskLinkedConversation(entry.summary');
  });

  it('keeps task ids out of titles and renders them in row metadata', () => {
    expect(source).toContain('title: taskTitle || resolveRowTitle(summary, summary.title)');
    expect(source).toContain('taskPresentation?.ticketLabel?.trim()');
    expect(source).toContain('requesterEmailFromSession(summary.sessionContext)');
    expect(source).toContain('rowMetadata.map((value, index)');
    expect(source).toContain('...customEntries.map(entry => entry.summary)');
    expect(source).toContain('...searchResults.map(result => ({');
    expect(source).toContain('taskLabelFromConversationTitle(result.title)');
    expect(source).toContain('searchMetadata.map((value, index)');
    expect(source.indexOf('const [searchResults')).toBeLessThan(
      source.indexOf('const taskPresentationCandidates')
    );
  });

  it('reconciles identical durable summaries only once', () => {
    expect(source).toContain('reconciledDurableSessionKeysRef');
    expect(source).toContain(
      'reconciledDurableSessionKeysRef.current.get(summary.id) === reconciliationKey'
    );
    expect(source).toContain(
      'reconciledDurableSessionKeysRef.current.set(summary.id, reconciliationKey)'
    );
  });
});

describe('RecentConversationsPanel responsive actions', () => {
  it('only offers active-session mini chats when floating chats are supported', () => {
    expect(source).toContain(
      "import { isFloatingChatViewport } from '../constants/responsiveLayout'"
    );
    expect(source).toContain('const supportsFloatingChats = useSupportsFloatingChats();');
    expect(source).toContain('{supportsFloatingChats ? (');
    expect(source).toContain('data-testid="open-active-session-mini-chats"');
  });
});

describe('RecentConversationsPanel approval scope', () => {
  it('passes the row owner for approval and rejection rather than the selected employee', () => {
    expect(source).toMatch(
      /approvePendingToolRequest\(\{\s*toolExecutionId,\s*agentId: row\.agentId,\s*sessionId: row\.sessionId/
    );
    expect(source).toMatch(
      /rejectPendingToolRequest\(\{\s*toolExecutionId,\s*agentId: row\.agentId,\s*reason:.*\s*sessionId: row\.sessionId/
    );
  });
});
