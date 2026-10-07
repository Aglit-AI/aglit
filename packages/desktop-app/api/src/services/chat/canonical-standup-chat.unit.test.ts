/** @jest-environment node */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ensureCanonicalStandupChat, stableStandupTitle,
  readCanonicalStandupSessionNames,
} from './canonical-standup-chat';
import {
  appendSessionTimelineEntry,
  readRecentSessionTimelineEntries,
} from './session-timeline-log';

describe('canonical stand-up pre-initialization', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-standup-test-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  const input = () => ({
    taskId: 'standup-task',
    deviceId: 'device-a',
    agentId: 'manager-a',
    title: 'Team Stand-up',
    resolveSessionPath: (sessionId: string) => path.join(root, sessionId),
  });
  const config = (sessionPath: string) =>
    JSON.parse(fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8'));

  it('creates one empty persisted chat on repeated and concurrent initialization', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => ensureCanonicalStandupChat(input()))
    );
    expect(new Set(results.map(result => result.sessionId)).size).toBe(1);
    expect(results.filter(result => result.created)).toHaveLength(1);
    expect(fs.readdirSync(root).filter(name => !name.startsWith('.'))).toEqual([
      results[0].sessionId,
    ]);
    expect(await readCanonicalStandupSessionNames(root)).toEqual([results[0].sessionId]);
    expect(config(results[0].sessionPath)).toMatchObject({
      taskId: 'standup-task',
      defaultStarred: true,
    });
    expect(readRecentSessionTimelineEntries(results[0].sessionPath, {})).toEqual([]);
    expect(Object.keys(config(results[0].sessionPath)).sort()).toEqual(['agentId', 'defaultStarred', 'deviceId', 'sessionId', 'taskId', 'title', 'titleSource']);
    expect(fs.readdirSync(results[0].sessionPath).sort()).toEqual([
      'session-config.json',
      'timeline',
    ]);
  });
  it('keeps the existing delivered session, history, user title, and config opt-out', async () => {
    const sessionPath = path.join(root, 'delivered-chat');
    fs.mkdirSync(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        agentId: 'manager-a',
        sessionId: 'delivered-chat',
        taskId: 'standup-task',
        title: 'My stand-up',
        titleSource: 'user',
        defaultStarred: false,
        customField: { preserved: true },
      })
    );
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      timestamp: '2026-10-01T00:00:00.000Z',
      content: 'Original history',
    });
    const before = readRecentSessionTimelineEntries(sessionPath, {});
    const result = await ensureCanonicalStandupChat({
      ...input(),
      canonicalSessionId: 'delivered-chat',
    });
    expect(result).toMatchObject({ sessionId: 'delivered-chat', created: false });
    expect(config(sessionPath)).toMatchObject({
      title: 'My stand-up',
      titleSource: 'user',
      defaultStarred: false,
      customField: { preserved: true },
    });
    expect(readRecentSessionTimelineEntries(sessionPath, {})).toEqual(before);
    expect(fs.readdirSync(root).filter(name => !name.startsWith('.'))).toEqual(['delivered-chat']);
    expect(await readCanonicalStandupSessionNames(root)).toEqual([]);
    expect((await ensureCanonicalStandupChat(input())).sessionId).toBe('delivered-chat');
  });
  it('adopts an existing index binding without duplicating the delivered chat', async () => {
    const identity = { taskId: 'standup-task', deviceId: 'device-a', agentId: 'manager-a', sessionId: 'old-delivered' };
    const sessionPath = path.join(root, identity.sessionId);
    fs.mkdirSync(sessionPath);
    fs.writeFileSync(path.join(sessionPath, 'session-config.json'), JSON.stringify({
      ...identity, title: 'My conversation', titleSource: 'user', defaultStarred: true,
    }));
    fs.writeFileSync(path.join(root, '.canonical-standups.json'), JSON.stringify({
      bindings: { 'previous-index-key': identity },
    }));
    appendSessionTimelineEntry(sessionPath, { role: 'user', timestamp: '2026-10-01T00:00:00.000Z', content: 'Keep this history' });
    const before = readRecentSessionTimelineEntries(sessionPath, {});
    const result = await ensureCanonicalStandupChat(input());
    expect(result).toMatchObject({ sessionId: identity.sessionId, created: false });
    expect(Object.keys(config(sessionPath)).sort()).toEqual(['agentId', 'defaultStarred', 'deviceId', 'sessionId', 'taskId', 'title', 'titleSource']);
    expect(config(sessionPath).title).toBe('My conversation');
    expect(readRecentSessionTimelineEntries(sessionPath, {})).toEqual(before);
    const index = JSON.parse(fs.readFileSync(path.join(root, '.canonical-standups.json'), 'utf8'));
    for (const binding of Object.values(index.bindings)) expect(binding).toEqual(identity);
    expect(await readCanonicalStandupSessionNames(root)).toEqual([identity.sessionId]);
    expect(fs.readdirSync(root).filter(name => !name.startsWith('.'))).toEqual([identity.sessionId]);
  });
  it('rejects persisted scope conflicts without changing the existing config', async () => {
    const sessionPath = path.join(root, 'delivered-chat');
    fs.mkdirSync(sessionPath);
    const original = JSON.stringify({ deviceId: 'device-b', sessionId: 'delivered-chat' });
    fs.writeFileSync(path.join(sessionPath, 'session-config.json'), original);
    await expect(
      ensureCanonicalStandupChat({ ...input(), canonicalSessionId: 'delivered-chat' })
    ).rejects.toThrow('deviceId conflicts');
    expect(fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8')).toBe(original);
    expect(fs.existsSync(path.join(sessionPath, 'timeline'))).toBe(false);
  });
  it('rejects invalid identity before resolving a path', async () => {
    const resolveSessionPath = jest.fn(() => root);
    await expect(
      ensureCanonicalStandupChat({ ...input(), canonicalSessionId: '../other', resolveSessionPath })
    ).rejects.toThrow('Invalid');
    expect(resolveSessionPath).not.toHaveBeenCalled();
  });
  it('uses different deterministic identities for different owning devices', async () => {
    const first = await ensureCanonicalStandupChat(input());
    const second = await ensureCanonicalStandupChat({ ...input(), deviceId: 'device-b' });
    expect(first.sessionId).not.toBe(second.sessionId);
  });
  it('discovers the old canonical before inference and rejects stale scope references', async () => {
    const result = await ensureCanonicalStandupChat(input());
    fs.utimesSync(result.sessionPath, new Date(0), new Date(0));
    for (let i = 0; i < 110; i++) fs.mkdirSync(path.join(root, 'new-chat-' + i));
    expect(await readCanonicalStandupSessionNames(root)).toEqual([result.sessionId]);
    const saved = config(result.sessionPath);
    fs.writeFileSync(
      path.join(result.sessionPath, 'session-config.json'),
      JSON.stringify({ ...saved, agentId: 'other-agent' })
    );
    expect(await readCanonicalStandupSessionNames(root)).toEqual([]);
    expect(readRecentSessionTimelineEntries(result.sessionPath, {})).toEqual([]);
  });
});

it("keeps standup occurrence dates out of titles", () => {
  expect(stableStandupTitle("Mike’s Team Stand-up — Oct 1, 2026, 11:00 AM PDT")).toBe("Mike’s Team Stand-up");
  expect(stableStandupTitle("Milly’s Team Standup")).toBe("Milly’s Team Standup");
});

it('removes an old timestamp while keeping the same canonical chat', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-standup-title-'));
  try {
    const resolveSessionPath = (id: string) => path.join(root, id);
    const input = {taskId:'task', deviceId:'device', agentId:'manager', title:"Mike's Team Standup", canonicalSessionId:'existing', resolveSessionPath};
    fs.mkdirSync(resolveSessionPath('existing'));
    fs.writeFileSync(path.join(resolveSessionPath('existing'),'session-config.json'), JSON.stringify({title:"Mike's Team Stand-up — Oct 1, 2026, 11:00 AM PDT",titleSource:'user'}));
    const result = await ensureCanonicalStandupChat(input);
    expect(result.sessionId).toBe('existing');
    const config = JSON.parse(fs.readFileSync(path.join(result.sessionPath,'session-config.json'),'utf8'));
    expect(config.title).toBe("Mike's Team Stand-up");
    expect(config.defaultStarred).toBe(true);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
