/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const TEST_USER_DATA_PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));

jest.mock('../../../../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn(() => TEST_USER_DATA_PATH),
  },
}));

import { appendSessionTimelineEntry } from '../../../../chat/session-timeline-log';
import { loadConversationHistory } from './chat-history-service';

describe('tool chat history service', () => {
  afterAll(() => {
    fs.rmSync(TEST_USER_DATA_PATH, { recursive: true, force: true });
  });

  it('loads history from canonical session storage before legacy agent storage', () => {
    const sessionId = 'canonical-session';
    const agentId = 'aglit-agle-agent';
    const canonicalPath = path.join(TEST_USER_DATA_PATH, 'sessions', sessionId);
    fs.mkdirSync(canonicalPath, { recursive: true });

    appendSessionTimelineEntry(canonicalPath, {
      role: 'user',
      content: 'Fix the pending message recovery.',
      timestamp: '2026-06-25T17:00:00.000Z',
    });

    const history = loadConversationHistory({ agentId, sessionId });

    expect(history).toEqual([
      expect.objectContaining({
        role: 'user',
        content: 'Fix the pending message recovery.',
        timestamp: '2026-06-25T17:00:00.000Z',
      }),
    ]);
  });

  it('falls back to legacy agent-scoped session storage', () => {
    const sessionId = 'legacy-session';
    const agentId = 'aglit-agle-agent';
    const legacyPath = path.join(TEST_USER_DATA_PATH, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(legacyPath, { recursive: true });

    appendSessionTimelineEntry(legacyPath, {
      role: 'assistant',
      content: 'Legacy history is still readable.',
      timestamp: '2026-06-25T17:01:00.000Z',
    });

    const history = loadConversationHistory({ agentId, sessionId });

    expect(history).toEqual([
      expect.objectContaining({
        role: 'assistant',
        content: 'Legacy history is still readable.',
        timestamp: '2026-06-25T17:01:00.000Z',
      }),
    ]);
  });

  it('ignores an empty canonical shell when agent-scoped history exists', () => {
    const sessionId = 'empty-canonical-shell';
    const agentId = 'aglit-agle-agent';
    const canonicalPath = path.join(TEST_USER_DATA_PATH, 'sessions', sessionId);
    const legacyPath = path.join(TEST_USER_DATA_PATH, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(canonicalPath, { recursive: true });
    fs.mkdirSync(legacyPath, { recursive: true });

    appendSessionTimelineEntry(legacyPath, {
      role: 'assistant',
      content: 'Agent-scoped follow-up is visible.',
      timestamp: '2026-06-25T17:02:00.000Z',
    });

    const history = loadConversationHistory({ agentId, sessionId });

    expect(history).toEqual([
      expect.objectContaining({
        role: 'assistant',
        content: 'Agent-scoped follow-up is visible.',
        timestamp: '2026-06-25T17:02:00.000Z',
      }),
    ]);
  });
});
