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
  it('keeps non-persisting read executions out of session state and provider lifecycle', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const annotateSpy = jest.spyOn(service, 'annotateLiveStreamToolStart');
    const logStartSpy = jest.spyOn(service, 'logToolExecutionStart');
    const logResultSpy = jest.spyOn(service, 'logToolExecution');
    const snapshotSpy = jest.spyOn(service, 'syncRemoteSnapshotsAfterTool');
    const resumeSpy = jest.spyOn(service, 'resumeAfterDeferredToolCompletion');
    const ensureSessionArtifactsSpy = jest.spyOn(service, 'ensureSessionArtifactsForTool');

    const req: any = {
      params: { agentId: 'root-agent' },
      body: {
        id: 'rpc-non-persisting-read',
        params: {
          name: 'p1_system',
          arguments: {
            action: 'view_action_input_schema',
            tool_name: 'p1_system',
            x_aglit_ai_tool_reason: 'Read UI state without mutating the chat lifecycle',
          },
        },
        _meta: {
          sessionId: 'completed-session-that-must-remain-inert',
          persistExecution: false,
          source: 'user',
        },
      },
      headers: {},
      get: jest.fn().mockReturnValue(undefined),
    };

    const { res, state } = buildMockResponse();
    await service.executeAgentTool(req, res);

    expect(state.payload?.error).toBeUndefined();
    expect(state.payload?.result?.content?.[0]?.text).toContain('Executed p1_system');
    expect(state.payload?.result?._meta?.context?.persistExecution).toBe(false);
    expect(annotateSpy).not.toHaveBeenCalled();
    expect(logStartSpy).not.toHaveBeenCalled();
    expect(logResultSpy).not.toHaveBeenCalled();
    expect(snapshotSpy).not.toHaveBeenCalled();
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(ensureSessionArtifactsSpy).not.toHaveBeenCalled();
    expect(
      fs.existsSync(
        harness.storage.getFullFilePath(
          [
            'agents',
            'root-agent',
            'sessions',
            'completed-session-that-must-remain-inert',
            'session-config.json',
          ],
          { ensureParent: false }
        )
      )
    ).toBe(false);
    expect(
      service.shouldAutoResumeDirectToolSession({
        meta: { persistExecution: false },
        sessionId: 'completed-session-that-must-remain-inert',
        toolName: 'p1_system',
        toolArgs: { action: 'view_action_input_schema' },
      })
    ).toBe(false);
  });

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
          name: 'p1_terminal',
          arguments: {
            action: 'type',
            text: 'dependency approval gate',
            x_aglit_ai_tool_reason: 'Verify pending approval gate behavior',
          },
        },
        _meta: {
          sessionId,
          persistExecution: false,
        },
      },
      headers: {},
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
    expect(state.payload?.result?.content?.[0]?.text).toContain('Executed p1_terminal');
    expect(state.payload?.result?.content?.[0]?.text).not.toContain('PENDING_APPROVAL:');
  });
});
