/// <reference types="jest" />
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { ReadableStream, TransformStream, WritableStream } from 'stream/web';

import { TaskTool } from './task-tool';

Object.assign(globalThis, {
  ReadableStream,
  WritableStream,
  TransformStream,
  MessageChannel,
  MessagePort,
});

const mockResolveWorkspaceScope = jest.fn();
const mockContainerResolve = jest.fn();
const mockGetManagedWorkspaceDeviceAssignments = jest.fn();
const mockIntroRelay = {
  evaluateAccessPolicyForInbound: jest.fn(),
  sendIntroEmail: jest.fn(),
};
const mockGetOrCreateIntroSession = jest.fn();
jest.mock('../../../../remote/remote-access-service', () => ({
  RemoteAccessService: class RemoteAccessService {},
}));
jest.mock('../../../../agent/manager-role-prompt', () => ({
  MANAGER_ROLE_PROMPT: 'Manager test prompt',
  withManagerRolePrompt: (prompt: unknown) => prompt,
}));
jest.mock('../../../../agent/agent-learning-service', () => ({
  AgentLearningService: class AgentLearningService {},
}));
jest.mock('../../../../core/warm-session-manager', () => ({
  WarmSessionManager: class WarmSessionManager {},
}));
jest.mock('../../../../system-settings-service', () => ({
  SystemSettingsService: class SystemSettingsService {},
}));
jest.mock('../../../../chat/pending-user-message-service', () => ({
  PendingUserMessageService: class PendingUserMessageService {},
}));
jest.mock('../../../../profile/terminal-profile-service', () => ({
  TerminalProfileService: class TerminalProfileService {},
}));
jest.mock('../../../../task/task-intro-session', () => ({
  getOrCreateTaskIntroSession: (...args: unknown[]) => mockGetOrCreateIntroSession(...args),
}));
jest.mock('../../../../task/task-email-relay-service', () => ({
  TaskEmailRelayService: class TaskEmailRelayService {},
  matchesInboundEmailTrigger: jest.fn(() => true),
}));

jest.mock('tsyringe', () => ({
  container: {
    resolve: (...args: unknown[]) => mockContainerResolve(...args),
    isRegistered: jest.fn(() => true),
    register: jest.fn(),
  },
  injectable: () => (target: unknown) => target,
  singleton: () => (target: unknown) => target,
  inject: () => () => {},
  delay: (factory: unknown) => factory,
}));

jest.mock('./workspace-scope', () => {
  const actual = jest.requireActual('./workspace-scope') as Record<string, unknown>;
  return {
    ...actual,
    resolveWorkspaceScope: (...args: unknown[]) => mockResolveWorkspaceScope(...args),
  };
});

jest.mock('../../../../workspace/workspace-service', () => {
  const actual = jest.requireActual('../../../../workspace/workspace-service') as Record<
    string,
    unknown
  >;
  return {
    ...actual,
    getManagedWorkspaceDeviceAssignments: (...args: unknown[]) =>
      mockGetManagedWorkspaceDeviceAssignments(...args),
  };
});

jest.mock('../../../../task/task-scheduler-service', () => ({
  getConfiguredTaskAgentId: (task: any) => task?.sequence?.tool?.config?.agentId,
  TaskSchedulerService: class TaskSchedulerService {},
}));

jest.mock('../../../../agent/agent-management-service', () => ({
  AgentManagementService: class AgentManagementService {},
}));

describe('TaskTool', () => {
  describe('intro email task boundary', () => {
    const task = {
      id: 'email-milly-task',
      name: 'Milly inbox',
      status: 'active',
      workspaceId: 'demo-workspace',
      trigger: [
        {
          type: 'email',
          provider: 'gmail',
          mailbox: 'allen@aglit.ai',
          to: 'milly@aglit.ai',
          allowPolicy: 'registered_company_or_allowed_sender',
        },
      ],
      sequence: {
        tool: {
          id: 'email',
          type: 'call-tool',
          config: { agentId: 'aglit-milly-agent', toolId: 'p1_chat' },
        },
      },
    };
    const context = { agentId: 'aglit-milly-agent', sessionId: 'sender-chat' };
    const args = {
      action: 'send_intro_email',
      taskId: task.id,
      recipientEmail: 'allen@aglit.ai',
    };
    let tool: TaskTool;
    beforeEach(() => {
      mockResolveWorkspaceScope.mockResolvedValue({
        workspaceId: 'demo-workspace',
        workspaceIdSource: 'session',
        defaultWorkspaceId: 'demo-workspace',
      });
      mockGetManagedWorkspaceDeviceAssignments.mockResolvedValue([]);
      mockContainerResolve.mockImplementation((token: any) =>
        token?.name === 'TaskEmailRelayService' ? mockIntroRelay : {}
      );
      mockIntroRelay.evaluateAccessPolicyForInbound.mockResolvedValue({ allowed: true });
      mockIntroRelay.sendIntroEmail.mockResolvedValue({
        sent: true,
        sentMessageId: 'sent-intro',
        sentThreadId: 'thread-intro',
      });
      mockGetOrCreateIntroSession.mockResolvedValue('jeremy-intro-chat');
      tool = new TaskTool(
        {
          getTaskForExecution: jest.fn().mockResolvedValue(task),
        } as any,
        {} as any,
        {
          getAgent: jest.fn().mockResolvedValue({ id: context.agentId, name: 'Milly' }),
        } as any
      );
      jest.spyOn(tool as any, 'resolveAccessibleTask').mockResolvedValue(task);
    });
    afterEach(() => {
      mockIntroRelay.evaluateAccessPolicyForInbound.mockReset();
      mockIntroRelay.sendIntroEmail.mockReset();
      mockGetOrCreateIntroSession.mockReset();
      jest.restoreAllMocks();
    });
    it('reuses the existing task policy before initializing or sending', async () => {
      const result = await tool.execute(args, context as any);
      expect(result.isError).toBe(false);
      expect(mockIntroRelay.evaluateAccessPolicyForInbound).toHaveBeenCalledWith(
        expect.objectContaining({ fromEmail: args.recipientEmail, toEmails: ['milly@aglit.ai'] }),
        task.trigger[0]
      );
      expect(mockGetOrCreateIntroSession).toHaveBeenCalledWith(
        {
          taskId: task.id,
          agentId: context.agentId,
          workspaceId: task.workspaceId,
          recipientEmail: args.recipientEmail,
        },
        expect.any(Object)
      );
      expect(mockIntroRelay.sendIntroEmail).toHaveBeenCalledWith({
        agentId: context.agentId,
        sessionId: 'jeremy-intro-chat',
        recipientEmail: args.recipientEmail,
        mailboxEmail: 'allen@aglit.ai',
        replyAlias: 'milly@aglit.ai',
        agentName: 'Milly',
        workspaceId: task.workspaceId,
        emailTaskId: task.id,
      });
    });
    it('rejects another agent before sending or creating a recipient chat', async () => {
      expect(
        (await tool.execute(args, { ...context, agentId: 'aglit-agle-agent' } as any)).isError
      ).toBe(true);
      expect(mockIntroRelay.sendIntroEmail).not.toHaveBeenCalled();
      expect(mockGetOrCreateIntroSession).not.toHaveBeenCalled();
    });
    it('keeps denied recipients out of the intro and login path', async () => {
      mockIntroRelay.evaluateAccessPolicyForInbound.mockResolvedValue({ allowed: false });
      expect((await tool.execute(args, context as any)).isError).toBe(true);
      expect(mockIntroRelay.sendIntroEmail).not.toHaveBeenCalled();
      expect(mockGetOrCreateIntroSession).not.toHaveBeenCalled();
    });
    it('preserves a paused inbox task', async () => {
      jest
        .spyOn(tool as any, 'resolveAccessibleTask')
        .mockResolvedValue({ ...task, status: 'paused' });
      expect((await tool.execute(args, context as any)).isError).toBe(true);
      expect(mockIntroRelay.sendIntroEmail).not.toHaveBeenCalled();
      expect(mockGetOrCreateIntroSession).not.toHaveBeenCalled();
    });
  });
});
