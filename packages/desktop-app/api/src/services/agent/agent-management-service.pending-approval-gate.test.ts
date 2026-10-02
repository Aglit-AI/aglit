/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';
import path from 'node:path';

import sharp from 'sharp';
import { container } from 'tsyringe';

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
import { captureApprovalNotificationWithDeadline } from './approval-notification-preview';
import * as approvalPreview from './approval-notification-preview';
import * as approvalImagePolicy from './approval-image-policy';
import { PausedToolService, type PendingApprovalEntry } from './paused-tool-service';
import { TaskService } from '../task/task-service';
import {
  clearUserCancelledFlag,
  markSessionAsUserCancelled,
} from '../chat/chat-orchestrator-service';

const harnessRoots: string[] = [];
const harnessServices: any[] = [];
const createHarness = async () => {
  const harness = await createDesktopAppTestHarness();
  harnessRoots.push(harness.storage.userDataPath);
  harnessServices.push(harness.agentManagementService);
  return harness;
};

afterEach(() => {
  for (const service of harnessServices.splice(0)) service.backgroundManager.shutdown();
  jest.restoreAllMocks();
  for (const root of harnessRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

jest.setTimeout(15_000);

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
  it.each([
    ['p1_file', { action: 'view', file_path: 'README.md' }],
    ['p1_task', { action: 'get', taskId: 'read-task' }],
    ['p1_iphone', { action: 'status' }],
  ])(
    'executes independently approved %s reads without consuming or replaying pending approval',
    async (toolName, toolArguments) => {
      const harness = await createHarness();
      const service = harness.agentManagementService as any;
      const approvals = service.toolApprovalService as PausedToolService;
      const pending: PendingApprovalEntry = {
        id: 'read-gate-approval',
        agentId: 'root-agent',
        toolName: 'p1_terminal',
        presentation: { resolvedToolId: 'p1_terminal', displayName: 'Terminal' },
        arguments: {},
        sessionId: 'read-gate-session',
        requestedAt: new Date().toISOString(),
        status: 'pending',
      };
      approvals.registerPendingApproval(pending);
      jest.spyOn(service, 'toolRequiresApproval').mockReturnValue(false);
      const dispatch = jest
        .spyOn(service.requireToolsProviderService(), 'executeTool')
        .mockResolvedValue({ content: [{ type: 'text', text: 'Read completed' }] });
      const wait = jest.spyOn(approvals, 'waitForApprovalResolution');
      const req: any = {
        params: { agentId: 'root-agent' },
        headers: {},
        get: jest.fn(),
        body: {
          id: 'read-while-pending',
          params: {
            name: toolName,
            arguments: {
              ...toolArguments,
              x_aglit_ai_tool_reason: 'Inspect task file',
            },
          },
          _meta: { sessionId: pending.sessionId, persistExecution: false },
        },
      };
      const { res, state } = buildMockResponse();
      await service.executeAgentTool(req, res);
      expect(state.payload?.result?.content?.[0]?.text).toContain('Read completed');
      expect(wait).not.toHaveBeenCalled();
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(approvals.getPendingApproval(pending.id)?.status).toBe('pending');
      approvals.resolvePendingApproval(pending.id, { status: 'approved' });
      await Promise.resolve();
      expect(dispatch).toHaveBeenCalledTimes(1);
    }
  );

  it('does not bypass a read that independently requires approval', async () => {
    const harness = await createHarness();
    const service = harness.agentManagementService as any;
    const approvals = service.toolApprovalService as PausedToolService;
    const pending: PendingApprovalEntry = {
      id: 'prior-approval',
      agentId: 'root-agent',
      toolName: 'p1_terminal',
      presentation: { resolvedToolId: 'p1_terminal', displayName: 'Terminal' },
      arguments: {},
      sessionId: 'sensitive-read-session',
      requestedAt: new Date().toISOString(),
      status: 'pending',
    };
    approvals.registerPendingApproval(pending);
    jest.spyOn(service, 'toolRequiresApproval').mockReturnValue(true);
    const wait = jest.spyOn(approvals, 'waitForApprovalResolution').mockResolvedValue({
      status: 'rejected',
      entry: { ...pending, status: 'rejected' },
    });
    const dispatch = jest.spyOn(service.requireToolsProviderService(), 'executeTool');
    const req: any = {
      params: { agentId: 'root-agent' },
      headers: {},
      get: jest.fn(),
      body: {
        id: 'sensitive-read-while-pending',
        params: {
          name: 'p1_file',
          arguments: {
            action: 'view',
            file_path: 'README.md',
            x_aglit_ai_tool_reason: 'Inspect sensitive file',
            x_aglit_ai_risk_score: 90,
            x_aglit_ai_approval_request: 'May I read this file?',
          },
        },
        _meta: { sessionId: pending.sessionId, persistExecution: false },
      },
    };
    const { res, state } = buildMockResponse();
    await service.executeAgentTool(req, res);
    expect(wait).toHaveBeenCalledWith(
      pending.id,
      expect.objectContaining({ pollerKind: 'dependency_waiter' })
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(state.payload?.result?.content?.[0]?.text).toContain('PENDING_APPROVAL_REJECTED');
    expect(approvals.getPendingApproval(pending.id)?.status).toBe('pending');
  });

  it('sends redacted text-only approval through the local push path after a stalled capture', async () => {
    const harness = await createHarness();
    const service = harness.agentManagementService as any;
    const send = jest.fn().mockResolvedValue([]);
    service.pushNotificationService = { sendToolApprovalNotification: send };
    jest.spyOn(service, 'getCurrentUserAccessToken').mockResolvedValue(null);
    jest.spyOn(service, 'resolveNotificationAgentName').mockResolvedValue('Agent');
    jest.spyOn(service, 'resolveNotificationTaskContext').mockResolvedValue({});
    jest.spyOn(service, 'resolveNotificationSessionScope').mockReturnValue({});

    const startedAt = performance.now();
    const image = await captureApprovalNotificationWithDeadline(
      () => new Promise<string | null>(() => {}),
      60
    );
    await service.sendToolApprovalPushNotification(
      'root-agent',
      'Agent',
      'session-1',
      'approval-1',
      'Terminal',
      'Review the command',
      'Can I run this command?',
      'Type',
      undefined,
      'Sensitive request details redacted',
      image ?? undefined
    );

    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(send).toHaveBeenCalledWith(
      null,
      'root-agent',
      'session-1',
      'approval-1',
      expect.objectContaining({
        toolArgs: 'Sensitive request details redacted',
        approvalImage: undefined,
      })
    );
  });

  it.each([
    [false, true],
    [true, true],
    [true, false],
  ])(
    'guards the hidden user composer with manual stop=%s and explicit resume=%s',
    async (manuallyStopped, resumeInactive) => {
      const harness = await createHarness();
      const service = harness.agentManagementService as any;
      const agent = service.registerEphemeralAgent({
        id: 'restricted-manager-agent',
        name: 'Restricted manager',
        systemPrompt: 'Manage work without direct chat tooling.',
        toolIds: ['p1_system'],
        categories: ['Test'],
        toolIdToAgentSpecificToolContext: {},
      });
      const executeTool = jest
        .spyOn(service.requireToolsProviderService(), 'executeTool')
        .mockResolvedValue({ content: [{ type: 'text', text: 'Message queued.' }] });
      jest.spyOn(service, 'logToolExecution').mockResolvedValue(undefined);
      const sessionId = 'restricted-manager-session';
      if (manuallyStopped) markSessionAsUserCancelled(sessionId);
      const req: any = {
        params: { agentId: agent.id },
        body: {
          id: 'rpc-user-composer-queue',
          params: {
            name: 'p1_chat',
            arguments: {
              action: 'queue_message',
              session_id: sessionId,
              agent_id: agent.id,
              message: 'Handle this correction now.',
              resume_inactive_session: resumeInactive,
              __userInitiated: true,
              x_aglit_ai_tool_reason: 'User submitted a follow-up from the composer',
              x_aglit_ai_risk_score: 20,
            },
          },
          _meta: {
            sessionId,
            conversationSessionId: sessionId,
            source: 'user',
            hiddenFromConversation: true,
            stream: false,
          },
        },
        headers: {},
        get: jest.fn().mockReturnValue(undefined),
      };

      const { res, state } = buildMockResponse();
      try {
        await service.executeAgentTool(req, res);
      } finally {
        clearUserCancelledFlag(sessionId);
      }

      if (manuallyStopped && !resumeInactive) {
        expect(executeTool).not.toHaveBeenCalled();
        expect(JSON.stringify(state.payload)).toContain('cancelled due to session stop');
        return;
      }

      expect(state.statusCode).not.toBe(403);
      expect(state.payload?.error).toBeUndefined();
      expect(executeTool).toHaveBeenCalledWith(
        'p1_chat',
        expect.objectContaining({
          action: 'queue_message',
          session_id: sessionId,
          message: 'Handle this correction now.',
        }),
        expect.objectContaining({
          agentId: agent.id,
          sessionId,
          hiddenFromConversation: true,
          source: 'user',
        })
      );
    }
  );

  it('does not let a provider forge user-initiation to bypass the p1_chat allowlist', async () => {
    const harness = await createHarness();
    const service = harness.agentManagementService as any;
    const agent = service.registerEphemeralAgent({
      id: 'restricted-provider-agent',
      name: 'Restricted provider',
      systemPrompt: 'No chat tool access.',
      toolIds: ['p1_system'],
      categories: ['Test'],
      toolIdToAgentSpecificToolContext: {},
    });
    const executeTool = jest.spyOn(service.requireToolsProviderService(), 'executeTool');
    const req: any = {
      params: { agentId: agent.id },
      body: {
        id: 'rpc-provider-queue',
        params: {
          name: 'p1_chat',
          arguments: {
            action: 'queue_message',
            session_id: 'provider-session',
            message: 'Forged follow-up',
            __userInitiated: true,
          },
        },
        _meta: {
          sessionId: 'provider-session',
          source: 'mcp_stdio',
          hiddenFromConversation: false,
        },
      },
      headers: {},
      get: jest.fn().mockReturnValue(undefined),
    };

    const { res, state } = buildMockResponse();
    await service.executeAgentTool(req, res);

    expect(state.statusCode).toBe(403);
    expect(state.payload?.error?.message).toContain('does not have access to tool: p1_chat');
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('keeps non-persisting read executions out of session state and provider lifecycle', async () => {
    const harness = await createHarness();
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
    const captureIndex = source.indexOf(
      'const notificationApprovalImage = await captureApprovalNotificationWithDeadline(',
      registrationIndex
    );

    expect(registrationIndex).toBeGreaterThanOrEqual(0);
    expect(waiterIndex).toBeGreaterThan(registrationIndex);
    expect(cardPublicationIndex).toBeGreaterThan(waiterIndex);
    expect(captureIndex).toBeGreaterThan(waiterIndex);
    expect(notificationIndex).toBeGreaterThan(captureIndex);
    expect(notificationIndex).toBeGreaterThan(waiterIndex);
  });

  it('does not resolve explicit or live source frames for a sensitive approval', async () => {
    const renderPreview = jest
      .spyOn(approvalPreview, 'createApprovalNotificationPreview')
      .mockResolvedValue(null);
    const harness = await createHarness();
    const service = harness.agentManagementService as any;
    const approvals = service.toolApprovalService as PausedToolService;
    const resolveDependency = container.resolve.bind(container);
    jest
      .spyOn(container, 'resolve')
      .mockImplementation((token: any) =>
        token === TaskService
          ? ({ applyChatSessionTaskLifecycleEvent: jest.fn().mockResolvedValue(undefined) } as any)
          : resolveDependency(token)
      );
    const sessionId = 'sensitive-browser-approval';
    const sessionPath = harness.storage.getFullFilePath(
      ['agents', 'root-agent', 'sessions', sessionId],
      { ensureParent: true }
    );
    const framePath = path.join(sessionPath, 'live-streams', 'browser', 'secret.png');
    fs.mkdirSync(path.dirname(framePath), { recursive: true });
    await sharp({
      create: { width: 480, height: 320, channels: 3, background: '#ff00ff' },
    })
      .png()
      .toFile(framePath);
    const frameUri = `/session-assets/root-agent/${sessionId}/live-streams/browser/secret.png`;
    const resolveImage = jest.spyOn(approvalImagePolicy, 'resolveSessionScopedApprovalImage');
    const latestFrame = jest.fn().mockResolvedValue({ frame: { path: frameUri } });
    jest.spyOn(service, 'resolvePendingApprovalStreamIdentity').mockResolvedValue({
      streamId: 'browser-test-stream',
      tabId: '42',
      windowName: 'Test browser',
    });
    jest.spyOn(service, 'getLiveStreamController').mockReturnValue({
      getLatestVisualFrameForIdentity: latestFrame,
    });
    const send = jest
      .spyOn(service, 'sendToolApprovalPushNotification')
      .mockResolvedValue(undefined);
    const req: any = {
      params: { agentId: 'root-agent' },
      body: {
        id: 'rpc-sensitive-approval',
        params: {
          name: 'p1_browser',
          arguments: {
            action: 'click',
            tabId: 42,
            selector: '#submit',
            sensitive_text: true,
            x_aglit_ai_tool_approval_image: frameUri,
            x_aglit_ai_tool_reason: 'Review the submission',
            x_aglit_ai_risk_score: 90,
            x_aglit_ai_approval_request: 'Can I submit this form?',
          },
        },
        _meta: { sessionId, useDesktopApprovals: true, source: 'mcp_stdio' },
      },
      headers: {},
      get: jest.fn().mockReturnValue(undefined),
    };
    const { res, state } = buildMockResponse();
    const pending = service.executeAgentTool(req, res);
    try {
      for (let attempt = 0; attempt < 80 && send.mock.calls.length === 0; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const entry = approvals.listPendingApprovalsForSession(sessionId)[0];
      expect(entry).toBeDefined();
      expect(state.payload).toBeUndefined();
      expect(send).toHaveBeenCalledTimes(1);
      expect(entry.approvalImage).toBeUndefined();
      expect(renderPreview).toHaveBeenCalledWith(
        expect.objectContaining({
          sensitiveText: true,
          sourceImageAssetUri: undefined,
        })
      );
      expect(resolveImage).not.toHaveBeenCalled();
      expect(latestFrame).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalled();
      const notificationImage = send.mock.calls[0]?.at(-1) as string | undefined;
      if (notificationImage) {
        expect(notificationImage).toContain('/approval-notifications/');
        const imagePath = path.join(
          sessionPath,
          'approval-notifications',
          path.basename(notificationImage)
        );
        const { data, info } = await sharp(imagePath).raw().toBuffer({ resolveWithObject: true });
        let magentaPixels = 0;
        for (let index = 0; index < data.length; index += info.channels) {
          if (data[index] > 220 && data[index + 1] < 60 && data[index + 2] > 180) {
            magentaPixels += 1;
          }
        }
        expect(magentaPixels).toBe(0);
      }
    } finally {
      const entry = approvals.listPendingApprovalsForSession(sessionId)[0];
      if (entry) approvals.resolvePendingApproval(entry.id, { status: 'rejected' });
      await Promise.race([
        pending,
        new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Sensitive approval did not settle')), 2_000)
        ),
      ]);
    }
    expect(state.payload?.error).toBeUndefined();
  });

  it.each(['response-close', 'request-aborted'])(
    'releases an abandoned dependency waiter on %s without resolving approval',
    async disconnect => {
      const harness = await createHarness();
      const service = harness.agentManagementService as any;
      const approvals = service.toolApprovalService as PausedToolService;
      const pending: PendingApprovalEntry = {
        id: 'disconnect-approval',
        agentId: 'root-agent',
        toolName: 'p1_system',
        presentation: { resolvedToolId: 'p1_system', displayName: 'System' },
        arguments: {},
        sessionId: 'disconnect-session',
        requestedAt: new Date().toISOString(),
        status: 'pending',
      };
      approvals.registerPendingApproval(pending);
      jest.spyOn(approvals, 'listPendingApprovalsForSession').mockReturnValue([pending]);
      const dispatch = jest.spyOn(service.requireToolsProviderService(), 'executeTool');
      const req: any = Object.assign(new EventEmitter(), {
        params: { agentId: 'root-agent' },
        headers: {},
        get: jest.fn(),
        body: {
          id: 'disconnect-read',
          params: {
            name: 'p1_terminal',
            arguments: {
              action: 'type',
              text: 'must never execute',
              x_aglit_ai_tool_reason: 'Verify waiter cleanup',
            },
          },
          _meta: { sessionId: pending.sessionId, persistExecution: false },
        },
      });
      const { res: response, state } = buildMockResponse();
      const res = Object.assign(new EventEmitter(), response);
      const running = service.executeAgentTool(req, res);
      for (let i = 0; i < 100 && !approvals.hasActivePoller(pending.id); i++) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      expect(approvals.hasActivePoller(pending.id)).toBe(true);
      req.emit('close');
      expect(approvals.hasActivePoller(pending.id)).toBe(true);
      if (disconnect === 'response-close') res.emit('close');
      else req.emit('aborted');
      await running;
      expect(approvals.hasActivePoller(pending.id)).toBe(false);
      expect((approvals as any).approvalResolvers.has(pending.id)).toBe(false);
      expect(approvals.getPendingApproval(pending.id)?.status).toBe('pending');
      expect(req.listenerCount('aborted')).toBe(0);
      expect(res.listenerCount('close')).toBe(0);
      expect(dispatch).not.toHaveBeenCalled();
      expect(state.payload).toBeUndefined();
      approvals.resolvePendingApproval(pending.id, { status: 'approved' });
      await Promise.resolve();
      expect(dispatch).not.toHaveBeenCalled();
    }
  );

  it('continues execution after dependency approval resolves as approved', async () => {
    const harness = await createHarness();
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
    const writeContinue = jest.fn();
    Object.assign(res, { writeContinue });
    await service.executeAgentTool(req, res);

    expect(waitForApprovalResolutionSpy).toHaveBeenCalledWith(
      pendingApprovalId,
      expect.objectContaining({
        pollerKind: 'dependency_waiter',
      })
    );
    expect(writeContinue).toHaveBeenCalledTimes(1);
    expect(writeContinue.mock.invocationCallOrder[0]).toBeLessThan(
      waitForApprovalResolutionSpy.mock.invocationCallOrder[0]
    );
    expect(state.payload?.result?.content?.[0]?.text).toContain('Executed p1_terminal');
    expect(state.payload?.result?.content?.[0]?.text).not.toContain('PENDING_APPROVAL:');
  });
});

describe('deferred tool continuation ownership', () => {
  it.each([
    ['standalone SDK receipt', undefined, false, false],
    ['SDK receipt alongside a provider', undefined, true, false],
    ['native metadata without an owner', 'mcp_stdio', false, false],
    ['native tool owned at dispatch', 'mcp_stdio', true, true],
  ])(
    '%s resumes only an existing native invocation',
    async (_label, source, hasProviderOwner, expected) => {
      const harness = await createHarness();
      const service = harness.agentManagementService as any;
      expect(
        service.shouldAutoResumeDirectToolSession({
          meta: { source },
          sessionId: 'tool-session',
          toolName: 'p1_employee',
          toolArgs: { action: 'get' },
          hasProviderOwner,
        })
      ).toBe(expected);
    }
  );
});

it('does not enqueue deferred recovery into a replacement live turn', async () => {
  const harness = await createHarness();
  const service = harness.agentManagementService as any;
  jest.spyOn(service, 'isSessionProviderActive').mockReturnValue(true);
  const resume = jest.spyOn(service, 'sendSessionResumeRequest').mockResolvedValue(undefined);
  await service.resumeAfterDeferredToolCompletion({
    agentId: 'root-agent',
    sessionId: 'replacement-turn',
    sessionPath: harness.storage.userDataPath,
    toolName: 'p1_employee',
    toolResult: { content: [{ type: 'text', text: 'Old tool completed.' }] },
  });
  expect(resume).not.toHaveBeenCalled();
});
