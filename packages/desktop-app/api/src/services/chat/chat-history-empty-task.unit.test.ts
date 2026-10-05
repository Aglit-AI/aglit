import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// History hydration needs session files, not provider dispatch or background services.
jest.mock('../agent/default-agent-service', () => ({
  DefaultAgentService: { getAgentById: () => null, getAllAgents: () => [] },
}));
jest.mock('../agent/paused-tool-service', () => ({ PausedToolService: class {} }));
jest.mock('../task/task-service', () => ({ TaskService: class {} }));
jest.mock('../core/file-storage-manager', () => ({ FileStorageManager: class {} }));
jest.mock('../core/warm-session-manager', () => ({ WarmSessionManager: class {} }));
jest.mock('../core/performance-metrics-service', () => ({ PerformanceMetricsService: class {} }));
jest.mock('../remote/remote-access-service', () => ({
  getManagedRemoteAccessDeviceOverrides: () => ({}),
}));
jest.mock('./chat-orchestrator-service', () => ({
  emitEventToSession: jest.fn(),
  isSessionActive: () => false,
  wasSessionFinalized: () => false,
}));

import { ChatHistoryService } from './chat-history-service';
import { ensureSessionTimeline } from './session-timeline-log';

it('opens an empty task project chat while leaving unrelated empty sessions absent', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-empty-task-chat-'));
  try {
    const agentId = 'agent-test';
    for (const [sessionId, taskId] of [
      ['project-chat', 'project-task'],
      ['unrelated-chat', undefined],
    ]) {
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId!);
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify({
          agentId,
          sessionId,
          taskId,
          workspaceId: 'ws-project',
          title: 'Notification center',
        })
      );
      ensureSessionTimeline(sessionPath);
    }
    const service = new ChatHistoryService(
      {
        userDataPath: tmpRoot,
        getFullFilePath: (parts: string[]) => path.join(tmpRoot, ...parts),
        get: async () => null,
        put: async () => undefined,
      } as any,
      { getStreamState: () => ({}), getStreamStateAsync: async () => ({}) } as any,
      { getSessionPausedAction: () => null } as any,
      { getTask: async () => null } as any
    );
    expect(await service.getConversationById('project-chat', agentId)).toMatchObject({
      id: 'project-chat',
      sessionContext: { taskId: 'project-task', workspaceId: 'ws-project' },
      messages: [],
      toolExecutions: [],
    });
    expect(await service.getConversationById('unrelated-chat', agentId)).toBeNull();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
