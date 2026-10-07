/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = ReadableStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = MessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = MessageChannel;
}

import 'reflect-metadata';
import { container } from 'tsyringe';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';
import type { PausedToolService } from './paused-tool-service';
import { TaskService } from '../task/task-service';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const buildMockResponse = () => {
  const state: { statusCode?: number; payload?: any } = {};
  const res: any = {
    status: jest.fn().mockImplementation((code: number) => {
      state.statusCode = code;
      return res;
    }),
    json: jest.fn().mockImplementation((payload: any) => {
      state.payload = payload;
      return res;
    }),
  };
  return { res, state };
};

describe('native approval MCP pause', () => {
  const services: any[] = [];
  afterEach(() => {
    for (const service of services.splice(0)) service.backgroundManager.shutdown();
  });
  it.each([
    ['p1_file', 'view', 'approved', 'dead'],
    ['p1_passwords', 'login', 'approved', 'dead'],
    ['p1_passwords', 'autofill', 'approved', 'dead'],
    ['p1_file', 'view', 'approved', 'live'],
    ['p1_file', 'view', 'approved', 'execution_error'],
    ['p1_file', 'view', 'approved', 'persistence_error'],
    ['p1_passwords', 'login', 'rejected', 'dead'],
    ['p1_passwords', 'get', 'not_required', 'dead'],
    ['p1_passwords', 'default', 'not_required', 'dead'],
  ] as const)(
    'keeps %s %s outstanding until native approval is %s (%s provider)',
    async (toolName, action, status, scenario) => {
      const harness = await createDesktopAppTestHarness();
      const service = harness.agentManagementService as any;
      services.push(service);
      container.registerInstance(TaskService, {
        applyChatSessionTaskLifecycleEvent: jest.fn().mockResolvedValue(undefined),
        resolveTaskBySessionId: jest.fn().mockResolvedValue(null),
      } as unknown as TaskService);
      const completionOrder: string[] = [];
      jest.spyOn(service, 'logToolExecution').mockImplementation(async () => {
        completionOrder.push('persist');
        if (scenario === 'persistence_error') throw new Error('Synthetic persistence failure');
      });
      jest.spyOn(service, 'isSessionProviderActive').mockReturnValue(scenario === 'live');
      const resume = jest
        .spyOn(service, 'resumeAfterDeferredToolCompletion')
        .mockImplementation(async () => {
          completionOrder.push('resume');
        });
      jest.spyOn(service, 'getLiveStreamController').mockReturnValue(null);
      const notifyApproval = jest
        .spyOn(service, 'sendToolApprovalPushNotification')
        .mockResolvedValue(undefined);
      const pausedToolService = service.toolApprovalService as PausedToolService;
      const sessionId = `session-native-approval-${toolName}-${action}-${status}-${scenario}-${randomUUID()}`;
      const executeTool = jest
        .spyOn(harness.toolsProviderService, 'executeTool')
        .mockResolvedValue({
          content: [{ type: 'text', text: 'Synthetic execution complete' }],
          isError: false,
        });
      if (scenario === 'execution_error')
        executeTool.mockRejectedValue(new Error('Synthetic tool failure'));
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'native-approval-pause-'));
      (harness.storage as any).userDataRoot = tmpRoot;
      Object.defineProperty(harness.storage, 'userDataPath', {
        value: tmpRoot,
        configurable: true,
      });
      (harness.storage as any).getFullFilePath = (
        segments: string[],
        options: { ensureDirectory?: boolean; ensureParent?: boolean } = {}
      ) => {
        const fullPath = path.join(tmpRoot, ...segments.filter(Boolean));
        if (options.ensureDirectory) {
          fs.mkdirSync(fullPath, { recursive: true });
        } else {
          fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        }
        return fullPath;
      };

      const req: any = {
        params: { agentId: 'root-agent' },
        body: {
          id: 'rpc-native-approval-pause',
          params: {
            name: toolName,
            arguments: {
              ...(action === 'default' ? {} : { action }),
              ...(toolName === 'p1_file'
                ? { file_path: __filename }
                : {
                    website: 'https://accounts.example.test/',
                    username: 'synthetic@example.test',
                    tab_id: 42,
                  }),
              x_aglit_ai_tool_reason: 'Verify native approval MCP pause',
              x_aglit_ai_risk_score: toolName === 'p1_file' ? 90 : 55,
              x_aglit_ai_approval_request: 'Approve viewing the native-approval pause probe file?',
            },
          },
          _meta: {
            sessionId,
            useDesktopApprovals: toolName === 'p1_file',
            // Caller-provided approval claims cannot authorize consumption.
            approvedExecution: true,
            source: 'mcp_stdio',
          },
        },
        headers: {},
        get: jest.fn().mockReturnValue(undefined),
      };

      const { res, state } = buildMockResponse();
      let executeError: unknown = null;
      const pending = service.executeAgentTool(req, res).catch((error: unknown) => {
        executeError = error;
      });

      if (status === 'not_required') {
        await pending;
        expect(executeError).toBeNull();
        expect(state.payload?.error).toBeUndefined();
        expect(pausedToolService.listPendingApprovalsForSession(sessionId)).toHaveLength(0);
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(executeTool.mock.calls[0]?.[2]?.approvedExecution).toBe(false);
        expect(executeTool.mock.calls[0]?.[1]?.x_aglit_ai_risk_score).toBe(20);
        fs.rmSync(tmpRoot, { recursive: true, force: true });
        return;
      }

      let pendingEntryId: string | null = null;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const pendingEntries = pausedToolService.listPendingApprovalsForSession(sessionId);
        if (pendingEntries.length > 0) {
          pendingEntryId = pendingEntries[0]?.id ?? null;
          if (notifyApproval.mock.calls.length > 0) break;
        }
        await sleep(50);
      }

      if (!pendingEntryId) {
        await Promise.race([pending, sleep(200)]);
        throw new Error(
          `native approval never paused; status=${String(state.statusCode)} payload=${JSON.stringify(state.payload)} error=${
            executeError instanceof Error ? executeError.message : String(executeError)
          }`
        );
      }
      expect(state.payload).toBeUndefined();
      expect(res.json).not.toHaveBeenCalled();
      expect(executeTool).not.toHaveBeenCalled();
      expect(notifyApproval).toHaveBeenCalledTimes(1);

      pausedToolService.resolvePendingApproval(pendingEntryId!, { status });
      await pending;
      expect(executeError).toBeNull();
      if (scenario !== 'execution_error') expect(state.payload?.error).toBeUndefined();

      expect(res.json).toHaveBeenCalled();
      const payloadText = JSON.stringify(state.payload ?? {});
      expect(payloadText).not.toContain('PENDING_APPROVAL');
      expect(state.payload?.result?._meta?.timedOut).not.toBe(true);
      expect(state.payload?.result?._meta?.deferred).not.toBe(true);
      if (status === 'approved') {
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(executeTool.mock.calls[0]?.[2]?.approvedExecution).toBe(true);
        if (scenario === 'live' || scenario === 'persistence_error') {
          expect(resume).not.toHaveBeenCalled();
          expect(completionOrder).toEqual(['persist']);
          fs.rmSync(tmpRoot, { recursive: true, force: true });
          return;
        }
        expect(resume).toHaveBeenCalledTimes(1);
        expect(resume).toHaveBeenCalledWith(
          expect.objectContaining({
            agentId: 'root-agent',
            sessionId,
            toolResult: expect.objectContaining({ isError: scenario === 'execution_error' }),
          })
        );
        expect(completionOrder).toEqual(['persist', 'resume']);
      } else {
        expect(executeTool).not.toHaveBeenCalled();
        expect(resume).not.toHaveBeenCalled();
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  );
});
