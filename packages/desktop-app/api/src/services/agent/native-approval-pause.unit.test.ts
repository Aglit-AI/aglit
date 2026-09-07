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

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';
import type { PausedToolService } from './paused-tool-service';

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
  it('keeps the MCP tools/call outstanding until the native approval is resolved', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const pausedToolService = service.toolApprovalService as PausedToolService;
    const sessionId = 'session-native-approval-pause';
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'native-approval-pause-'));
    (harness.storage as any).userDataRoot = tmpRoot;
    (harness.storage as any).userDataPath = tmpRoot;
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
          name: 'p1_file',
          arguments: {
            action: 'view',
            file_path: __filename,
            x_aglit_ai_tool_reason: 'Verify native approval MCP pause',
            x_aglit_ai_risk_score: 90,
            x_aglit_ai_approval_request: 'Approve viewing the native-approval pause probe file?',
          },
        },
        _meta: {
          sessionId,
          useDesktopApprovals: true,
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

    let pendingEntryId: string | null = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const pendingEntries = pausedToolService.listPendingApprovalsForSession(sessionId);
      if (pendingEntries.length > 0) {
        pendingEntryId = pendingEntries[0]?.id ?? null;
        break;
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

    pausedToolService.resolvePendingApproval(pendingEntryId!, { status: 'approved' });
    await Promise.race([pending, sleep(8000)]);

    expect(res.json).toHaveBeenCalled();
    const payloadText = JSON.stringify(state.payload ?? {});
    expect(payloadText).not.toContain('PENDING_APPROVAL');
    expect(state.payload?.result?._meta?.timedOut).not.toBe(true);
    expect(state.payload?.result?._meta?.deferred).not.toBe(true);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
});
