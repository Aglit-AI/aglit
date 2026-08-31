import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { appendSessionTimelineEntry } from './session-timeline-log';
import { ConversationSearchService } from './conversation-search-service';

describe('ConversationSearchService incremental indexing', () => {
  let tempRoot: string;
  let service: ConversationSearchService;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-conversation-index-'));
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    };
    service = new ConversationSearchService(storageManager as any);
  });

  afterEach(() => {
    service.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('indexes a changed session directly without scanning the userData tree', async () => {
    const agentId = 'aglit-agle-agent';
    const sessionId = 'session-indexed-directly';
    const sessionPath = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ agentId, title: 'Indexed directly' }),
      'utf8'
    );

    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Find the unique incremental lighthouse phrase',
      timestamp: new Date().toISOString(),
    });

    await new Promise(resolve => setTimeout(resolve, 350));
    const results = await service.search('incremental lighthouse', 5);

    expect(results).toHaveLength(1);
    expect(results[0]).toEqual(
      expect.objectContaining({
        sessionId,
        agentId,
        title: 'Find the unique incremental lighthouse phrase',
      })
    );
  });

  it('does not block a search on the paced historical backfill', async () => {
    const backfill = jest
      .spyOn(service, 'indexAllConversations')
      .mockImplementation(() => new Promise(() => undefined));

    await expect(service.search('anything', 5)).resolves.toEqual([]);
    expect(backfill).not.toHaveBeenCalled();

    await new Promise(resolve => setTimeout(resolve, 0));
    expect(backfill).toHaveBeenCalledTimes(1);
  });
});
