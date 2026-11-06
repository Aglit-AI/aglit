/// <reference types="jest" />

import 'reflect-metadata';

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

Object.assign(globalThis, {
  ReadableStream,
  WritableStream,
  TransformStream,
  MessageChannel,
  MessagePort,
});

const REVIEW_DATABASE = 'workspace-task-review-artifacts';
const WORKSPACE_ID = 'review-recursion-process-harness';
const PRIMARY_EMPLOYEE_ID = 'review-recursion-primary-agent';
const REVIEW_TEXT = [
  '# Evidence quality',
  'The canonical inventory and latest-run evidence are sufficient for this deterministic review.',
  'No session hydration or replacement task creation was needed, and the evidence remained stable.',
  '## Incorrectly resolved',
  'None found in the bounded evidence.',
  '## Duplicates',
  'None found.',
  '## Blockers and stalls',
  'None found.',
  '## Runnable',
  'The single harness task remains intentionally active.',
  '## Continuations',
  'Continue only in the original task session if later evidence requires it.',
].join('\n\n');

const waitFor = async (predicate: () => Promise<boolean>, description: string): Promise<void> => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${description}`);
};

export const runWorkspaceTaskQualityReviewProcessHarness = async (): Promise<
  Record<string, unknown>
> => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-task-review-recursion-'));
  process.env.AGLIT_USER_DATA_PATH = tempRoot;
  process.env.AGLIT_SQLITE_STORAGE_NAMESPACES = 'tasks,workspaces,workspace-task-review-artifacts';
  process.env.AGLIT_SUPPRESS_STORAGE_LOGS = '1';

  try {
    const [{ container }, { FileStorageManager }, { TaskService }, { TaskTool }, { ChatTool }] =
      await Promise.all([
        import('tsyringe'),
        import('../../../../core/file-storage-manager'),
        import('../../../../task/task-service'),
        import('./task-tool'),
        import('./chat-tool'),
      ]);
    const { ToolsProviderService } = await import('../../../tools-provider-service');
    const { ChatHistoryService } = await import('../../../../chat/chat-history-service');

    const storage = new FileStorageManager();
    const taskService = new TaskService(storage);
    const taskTool = new TaskTool(taskService, {} as never);
    const chatTool = new ChatTool({} as never, {} as never, {} as never);
    let reviewInvocationCount = 0;

    const reviewTransport = {
      executeTool: async (toolId: string, args: Record<string, unknown>, context: any) => {
        assert.equal(toolId, 'p1_chat');
        assert.deepEqual(args.tool_ids, ['p1_system']);
        assert.equal((args.tool_ids as string[]).includes('p1_task'), false);
        assert.equal(context?.metadata?.workspaceTaskQualityReview, true);
        assert.equal((args.context as any)?.workspaceTaskQualityReview, true);

        const before = (await taskService.listTasks({ workspaceId: WORKSPACE_ID })).length;
        const linkedTask = await (chatTool as any).ensureTaskForNewChatSession({
          sessionId: String(args.create_session_id),
          sessionPath: path.join(tempRoot, 'review-session'),
          employeeId: PRIMARY_EMPLOYEE_ID,
          workspaceId: WORKSPACE_ID,
          context,
        });
        const after = (await taskService.listTasks({ workspaceId: WORKSPACE_ID })).length;
        assert.equal(linkedTask, null);
        assert.equal(after, before, 'review chat must not create a task record');
        reviewInvocationCount += 1;
        return { content: [{ type: 'text', text: REVIEW_TEXT }] };
      },
    };

    container.registerInstance(FileStorageManager, storage);
    container.registerInstance(ToolsProviderService, reviewTransport as never);
    container.registerInstance(ChatHistoryService, {
      getConversationById: async () => null,
    } as never);

    await storage.put('workspaces', `reference:${WORKSPACE_ID}`, {
      id: WORKSPACE_ID,
      enabled: true,
      primaryAssistantEmployeeId: PRIMARY_EMPLOYEE_ID,
    });
    await taskService.createTask({
      name: 'Exercise task review recursion guard',
      description: 'Canonical seed record for the process integration harness.',
      workspaceId: WORKSPACE_ID,
      status: 'active',
      categories: ['Integration'],
    } as never);
    const baselineTasks = await taskService.listTasks({ workspaceId: WORKSPACE_ID });
    assert.equal(baselineTasks.length, 1);

    const fingerprints: string[] = [];
    const refreshCount = 4;
    for (let index = 0; index < refreshCount; index += 1) {
      if (index === 2) {
        const previous = await storage.get<any>(REVIEW_DATABASE, WORKSPACE_ID);
        assert(previous);
        await storage.put(REVIEW_DATABASE, WORKSPACE_ID, {
          ...previous,
          agentReview: {
            ...previous.agentReview,
            requestedAt: Date.now() - 8 * 60 * 60 * 1000 - 1,
          },
        });
      }

      const result = await taskTool.execute(
        { action: 'summarize_workspace', workspaceId: WORKSPACE_ID } as never,
        { employeeId: PRIMARY_EMPLOYEE_ID, sessionId: `review-refresh-${index}` } as never
      );
      assert.equal(result.isError, false);
      const expectedInvocationCount = index < 2 ? 1 : 2;
      if (index === 0 || index === 2) {
        await waitFor(
          async () => reviewInvocationCount === expectedInvocationCount,
          `review invocation ${expectedInvocationCount}`
        );
      } else {
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(reviewInvocationCount, expectedInvocationCount);
      }
      await waitFor(
        async () => {
          const artifact = await storage.get<any>(REVIEW_DATABASE, WORKSPACE_ID);
          return artifact?.agentReview?.status === 'ready';
        },
        `ready artifact ${index + 1}`
      );
      await new Promise(resolve => setTimeout(resolve, 0));
      fingerprints.push((await storage.get<any>(REVIEW_DATABASE, WORKSPACE_ID)).fingerprint);
    }

    const finalTasks = await taskService.listTasks({ workspaceId: WORKSPACE_ID });
    const artifactKeys = await storage.list(REVIEW_DATABASE);
    const finalArtifact = await storage.get<any>(REVIEW_DATABASE, WORKSPACE_ID);
    assert.equal(finalTasks.length, baselineTasks.length);
    assert.equal(finalTasks.length - baselineTasks.length, 0);
    assert.equal(reviewInvocationCount, 2);
    assert.equal(new Set(fingerprints).size, 1, 'task evidence fingerprint must stabilize');
    assert.equal(artifactKeys.length, 1);
    assert.equal(artifactKeys[0], WORKSPACE_ID);
    assert.equal(finalArtifact.agentReview.status, 'ready');
    assert.equal(finalArtifact.agentReview.sourceFingerprint, finalArtifact.fingerprint);

    return {
      marker: 'workspace-task-quality-review-process-harness',
      reviewInvocations: reviewInvocationCount,
      taskRecordsCreated: finalTasks.length - baselineTasks.length,
      reviewerToolIds: ['p1_system'],
      stableFingerprint: fingerprints[0],
      artifactKeys,
      artifactStatus: finalArtifact.agentReview.status,
    };
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
};

describe('workspace task quality review process harness', () => {
  it('runs the SQLite-backed recursion scenario', async () => {
    const report = await runWorkspaceTaskQualityReviewProcessHarness();
    console.log(JSON.stringify(report));
    expect(report).toMatchObject({
      reviewInvocations: 2,
      taskRecordsCreated: 0,
      reviewerToolIds: ['p1_system'],
      artifactKeys: [WORKSPACE_ID],
      artifactStatus: 'ready',
    });
  });
});
