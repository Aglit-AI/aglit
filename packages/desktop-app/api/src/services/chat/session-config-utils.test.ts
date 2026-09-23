import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { writeSessionConfigFile } from './session-config-utils';

describe('writeSessionConfigFile', () => {
  let tempDir: string;
  let configPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-session-config-'));
    configPath = path.join(tempDir, 'session-config.json');
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('preserves durable task linkage when a queued stale snapshot writes afterward', async () => {
    const linkWrite = writeSessionConfigFile(configPath, {
      deviceId: 'mike-device',
      workspaceId: 'workspace-1',
      taskId: 'task-1',
      ticketId: 'AGLE-1',
      ticketNumber: 1,
      title: 'Linked chat',
    });
    const staleProviderWrite = writeSessionConfigFile(configPath, {
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.6-sol' },
      title: 'Linked chat',
    });

    await Promise.all([linkWrite, staleProviderWrite]);

    expect(JSON.parse(fs.readFileSync(configPath, 'utf-8'))).toMatchObject({
      deviceId: 'mike-device',
      workspaceId: 'workspace-1',
      taskId: 'task-1',
      ticketId: 'AGLE-1',
      ticketNumber: 1,
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.6-sol' },
    });
  });

  it('allows an explicit linkage value to replace the persisted value', async () => {
    await writeSessionConfigFile(configPath, {
      deviceId: 'mike-device',
      workspaceId: 'workspace-1',
      taskId: 'task-1',
    });
    await writeSessionConfigFile(configPath, {
      workspaceId: 'workspace-2',
      taskId: 'task-2',
    });

    expect(JSON.parse(fs.readFileSync(configPath, 'utf-8'))).toMatchObject({
      workspaceId: 'workspace-2',
      taskId: 'task-2',
    });
  });

  it('preserves a user-owned title across stale session config writes', async () => {
    await writeSessionConfigFile(configPath, {
      title: 'Pinned by the user',
      titleSource: 'user',
    });
    await writeSessionConfigFile(configPath, {
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.6-sol' },
    });

    expect(JSON.parse(fs.readFileSync(configPath, 'utf-8'))).toMatchObject({
      title: 'Pinned by the user',
      titleSource: 'user',
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.6-sol' },
    });
  });

  it('rejects an agent title overwrite after a user-owned title is persisted', async () => {
    await writeSessionConfigFile(configPath, {
      title: 'Pinned by the user',
      titleSource: 'user',
    });
    await writeSessionConfigFile(configPath, {
      title: 'Automatic agent title',
      titleSource: 'agent',
    });

    expect(JSON.parse(fs.readFileSync(configPath, 'utf-8'))).toMatchObject({
      title: 'Pinned by the user',
      titleSource: 'user',
    });
  });
});
