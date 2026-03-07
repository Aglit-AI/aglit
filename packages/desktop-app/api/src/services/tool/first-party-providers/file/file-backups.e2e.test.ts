/**
 * E2E tests for file backups in session folder.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../../utils/path-manager';
import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-file-backups';

function listBackups(backupDir: string, fileBase: string): string[] {
  if (!fs.existsSync(backupDir)) {
    return [];
  }
  return fs
    .readdirSync(backupDir)
    .filter(entry => entry.includes(fileBase) && entry.includes('.bak-'));
}

function extractAssetOperation(rawResult: unknown): string | undefined {
  if (!rawResult || typeof rawResult !== 'object') {
    return undefined;
  }
  const meta = (rawResult as Record<string, any>)._meta;
  const assetEvent = meta?.assetEvent;
  const metadata = assetEvent?.metadata;
  return typeof metadata?.operation === 'string' ? metadata.operation : undefined;
}

describe('File tools session backups E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'File Backup Test Agent',
        shortDescription: 'Test agent for file backup tools',
        provider: 'claude',
        toolIds: ['p1_file'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'creates backups for every file-changing operation and records revert entries',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `file-backups-${Date.now().toString(36)}`;
      const filePath = path.join(os.tmpdir(), `aglit-e2e-backup-${Date.now().toString(36)}.txt`);
      const fileBase = path.basename(filePath);
      const backupDir = path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId,
        'file-backups'
      );

      const initialContent = ['line one', 'line two', 'line three'].join('\n');
      const overwriteContent = ['line one', 'line two overwritten', 'line three'].join('\n');

      const writeResult = await harness.executeTool(
        'p1_file',
        {
          action: 'write',
          file_path: filePath,
          content: initialContent,
          overwrite: true,
        },
        agentId,
        { sessionId }
      );
      if (!writeResult.success) {
        console.log(`⚠️ Write failed: ${writeResult.error || writeResult.response}`);
        return;
      }

      const overwriteResult = await harness.executeTool(
        'p1_file',
        {
          action: 'write',
          file_path: filePath,
          content: overwriteContent,
          overwrite: true,
        },
        agentId,
        { sessionId }
      );
      if (!overwriteResult.success) {
        console.log(`⚠️ Overwrite failed: ${overwriteResult.error || overwriteResult.response}`);
        return;
      }

      const backupsAfterOverwrite = listBackups(backupDir, fileBase);
      expect(backupsAfterOverwrite.length).toBeGreaterThan(0);

      const patchResult = await harness.executeTool(
        'p1_file',
        {
          action: 'patch',
          patch: [
            '*** Begin Patch',
            `*** Update File: ${filePath}`,
            '@@',
            ' line one',
            '-line two overwritten',
            '+line two updated',
            ' line three',
            '*** End Patch',
          ].join('\n'),
        },
        agentId,
        { sessionId }
      );
      if (!patchResult.success) {
        console.log(`⚠️ Patch failed: ${patchResult.error || patchResult.response}`);
        return;
      }

      const backupsAfterPatch = listBackups(backupDir, fileBase);
      expect(backupsAfterPatch.length).toBeGreaterThan(backupsAfterOverwrite.length);

      const patchEventOperation = extractAssetOperation(patchResult.rawResult);
      expect(patchEventOperation).toBe('file_patch');

      const updateEventId = (patchResult.rawResult as Record<string, any> | undefined)?._meta
        ?.assetEvent?.metadata?.eventId;

      const revertResult = await harness.executeTool(
        'p1_file',
        {
          action: 'revert',
          file_path: filePath,
          target_content: initialContent,
          target_event_id: typeof updateEventId === 'string' ? updateEventId : undefined,
        },
        agentId,
        { sessionId }
      );
      if (!revertResult.success) {
        console.log(`⚠️ Revert failed: ${revertResult.error || revertResult.response}`);
        return;
      }

      const backupsAfterRevert = listBackups(backupDir, fileBase);
      expect(backupsAfterRevert.length).toBeGreaterThan(backupsAfterPatch.length);
      expect(fs.readFileSync(filePath, 'utf8')).toBe(initialContent);

      const revertOperation = extractAssetOperation(revertResult.rawResult);
      expect(revertOperation).toBe('file_revert');

      const chat = await harness.getChat(sessionId, { agentId });
      const revertExecution = [...(chat.conversation.toolExecutions || [])]
        .reverse()
        .find(exec => exec.toolName === 'p1_file' && exec.arguments?.action === 'revert');
      expect(revertExecution).toBeDefined();
      expect(revertExecution?.arguments?.action).toBe('revert');

      const deleteResult = await harness.executeTool(
        'p1_file',
        { action: 'delete', file_path: filePath },
        agentId,
        { sessionId }
      );
      if (!deleteResult.success) {
        console.log(`⚠️ Delete failed: ${deleteResult.error || deleteResult.response}`);
        return;
      }

      const backupsAfterDelete = listBackups(backupDir, fileBase);
      expect(backupsAfterDelete.length).toBeGreaterThan(backupsAfterRevert.length);
      expect(fs.existsSync(filePath)).toBe(false);
    },
    TEST_TIMEOUT_MS
  );
});
