import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let mockUserDataPath = path.join(os.tmpdir(), `aglit-agent-memory-${Date.now().toString(36)}`);

jest.mock('../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn(() => mockUserDataPath),
  },
}));

import {
  applyAgentGlobalMemoryUpdates,
  readAgentMemories,
  readAgentMemoriesWithMetadata,
  writeAgentMemories,
} from './agent-memory-storage';

describe('agent-memory-storage global memory updates', () => {
  beforeEach(() => {
    mockUserDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-agent-memory-'));
  });

  afterEach(() => {
    fs.rmSync(mockUserDataPath, { recursive: true, force: true });
  });

  it('applies create/update/delete patch operations without clobbering unrelated entries', async () => {
    const agentId = 'memory-test-agent';

    await writeAgentMemories(agentId, 'legacy memory');
    const initial = await readAgentMemoriesWithMetadata(agentId);
    expect(initial?.entries.length).toBe(1);
    expect(initial?.entries[0]?.id).toBe('global-memory');

    await applyAgentGlobalMemoryUpdates(agentId, [{ content: 'new memory entry' }]);
    let updated = await readAgentMemoriesWithMetadata(agentId);
    expect(updated?.entries.length).toBe(2);
    expect((updated?.text || '').includes('legacy memory')).toBe(true);
    expect((updated?.text || '').includes('new memory entry')).toBe(true);

    const legacyEntry = updated?.entries.find(entry => entry.id === 'global-memory');
    const newEntry = updated?.entries.find(entry => entry.id !== 'global-memory');
    expect(legacyEntry).toBeTruthy();
    expect(newEntry).toBeTruthy();

    await applyAgentGlobalMemoryUpdates(agentId, [
      { id: legacyEntry!.id, content: 'legacy memory updated' },
      { id: newEntry!.id, content: '', delete: true },
    ]);

    updated = await readAgentMemoriesWithMetadata(agentId);
    expect(updated?.entries.length).toBe(1);
    expect(updated?.entries[0]?.id).toBe('global-memory');
    expect(updated?.entries[0]?.content).toBe('legacy memory updated');

    const finalText = await readAgentMemories(agentId);
    expect(finalText).toBe('legacy memory updated');
  });
});
