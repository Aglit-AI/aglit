/// <reference types="jest" />
/** @jest-environment node */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-delivery-'));
jest.mock('../core/file-storage-manager', () => ({
  FileStorageManager: jest.fn().mockImplementation(() => ({
    userDataPath: mockRoot,
    getFullFilePath: (
      parts: string[],
      options?: { ensureDirectory?: boolean; ensureParent?: boolean }
    ) => {
      const target = path.join(mockRoot, ...parts);
      if (options?.ensureDirectory) fs.mkdirSync(target, { recursive: true });
      else if (options?.ensureParent) fs.mkdirSync(path.dirname(target), { recursive: true });
      return target;
    },
  })),
}));
jest.mock('./chat-orchestrator-service', () => ({ emitEventToSession: jest.fn() }));
import { deliverAssistantTimelineMessage } from './assistant-message-delivery';
import { emitEventToSession } from './chat-orchestrator-service';
import { readRecentSessionTimelineEntries } from './session-timeline-log';

afterAll(() => fs.rmSync(mockRoot, { recursive: true, force: true }));
it('persists speech in the agent-owned transcript and emits the same durable message', () => {
  const options = {
    agentId: 'manager',
    sessionId: 'task-session',
    content: 'I received your update.',
    source: 'avatar_speak',
  };
  const entry = deliverAssistantTimelineMessage(options);
  expect(entry?.content).toBe(options.content);
  const entries = readRecentSessionTimelineEntries(
    path.join(mockRoot, 'agents', 'manager', 'sessions', 'task-session'),
    { limit: 10 }
  );
  expect(entries).toHaveLength(1);
  expect(entries[0].content).toBe(options.content);
  expect(fs.existsSync(path.join(mockRoot, 'sessions', 'task-session', 'timeline'))).toBe(false);
  expect(emitEventToSession).toHaveBeenCalledWith(
    'task-session',
    expect.objectContaining({
      type: 'message_added',
      message: expect.objectContaining({ content: options.content }),
    })
  );
  deliverAssistantTimelineMessage(options);
  expect(emitEventToSession).toHaveBeenCalledTimes(1);
});
