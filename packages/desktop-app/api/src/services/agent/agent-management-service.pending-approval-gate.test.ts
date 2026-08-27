/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import * as fs from 'node:fs';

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

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';
import { PausedToolService, type PendingApprovalEntry } from './paused-tool-service';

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

describe('AgentManagementService pending-approval dependency gate', () => {
  it('installs the execution waiter before publishing an approval card', () => {
    const source = fs.readFileSync(require.resolve('./agent-management-service'), 'utf8');
    const registrationIndex = source.indexOf(
      'this.toolApprovalService.registerPendingApproval(pendingEntry);'
    );
    const waiterIndex = source.indexOf('const approvalResolutionPromise =', registrationIndex);
    const cardPublicationIndex = source.indexOf("type: 'tool_start' as const", registrationIndex);
    const notificationIndex = source.indexOf(
      'await this.sendToolApprovalPushNotification(',
      registrationIndex
    );

    expect(registrationIndex).toBeGreaterThanOrEqual(0);
    expect(waiterIndex).toBeGreaterThan(registrationIndex);
    expect(cardPublicationIndex).toBeGreaterThan(waiterIndex);
    expect(notificationIndex).toBeGreaterThan(waiterIndex);
  });

  it('continues execution after dependency approval resolves as approved', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const pausedToolService = service.toolApprovalService as PausedToolService;

    const sessionId = 'session-pending-approval-gate';
    const pendingApprovalId = 'pending-approval-1';
    const pendingEntry: PendingApprovalEntry = {
      id: pendingApprovalId,
      agentId: 'root-agent',
      toolName: 'p1_system',
      presentation: {
        resolvedToolId: 'p1_system',
        displayName: 'System',
      },
      arguments: { action: 'execute_tools' },
      sessionId,
      requestedAt: new Date().toISOString(),
      status: 'pending',
    };

    jest.spyOn(pausedToolService, 'listPendingApprovalsForSession').mockReturnValue([pendingEntry]);
    const waitForApprovalResolutionSpy = jest
      .spyOn(pausedToolService, 'waitForApprovalResolution')
      .mockResolvedValue({
        status: 'approved',
        entry: {
          ...pendingEntry,
          status: 'approved',
          resolvedAt: new Date().toISOString(),
        },
      });

    const req: any = {
      params: { agentId: 'root-agent' },
      body: {
        id: 'rpc-pending-approval-gate',
        params: {
          name: 'p1_memory',
          arguments: {
            action: 'search',
            query: 'pending approval gate',
            x_aglit_ai_tool_reason: 'Verify pending approval gate behavior',
          },
        },
        _meta: {
          sessionId,
        },
      },
      get: jest.fn().mockReturnValue(undefined),
    };

    const { res, state } = buildMockResponse();
    await service.executeAgentTool(req, res);

    expect(waitForApprovalResolutionSpy).toHaveBeenCalledWith(
      pendingApprovalId,
      expect.objectContaining({
        pollerKind: 'dependency_waiter',
      })
    );
    expect(state.statusCode).toBe(200);
    expect(state.payload?.result?.content?.[0]?.text).toContain('Executed p1_memory');
    expect(state.payload?.result?.content?.[0]?.text).not.toContain('PENDING_APPROVAL:');
  });
});
