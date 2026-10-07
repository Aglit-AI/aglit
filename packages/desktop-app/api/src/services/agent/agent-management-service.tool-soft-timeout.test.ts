/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

describe('AgentManagementService tool response soft-timeouts', () => {
  it('applies soft-timeouts outside MCP stdio so task and email runs cannot stall indefinitely', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    expect(
      service.resolveToolResponseSoftTimeoutMillis('p1_custom', {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_chatgpt',
        payload: { action: 'send_message' },
      })
    ).toBe(8000);

    expect(
      service.resolveToolResponseSoftTimeoutMillis(
        'p1_terminal',
        { action: 'open' },
        { source: 'user', userInitiated: true }
      )
    ).toBe(10000);
  });

  it('keeps explicit p1_system wait/respond/input actions out of soft-timeouts', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    expect(
      service.resolveToolResponseSoftTimeoutMillis('p1_system', { action: 'wait' })
    ).toBeNull();
    expect(
      service.resolveToolResponseSoftTimeoutMillis('p1_system', { action: 'respond_to_user' })
    ).toBeNull();
    expect(
      service.resolveToolResponseSoftTimeoutMillis('p1_system', { action: 'request_user_input' })
    ).toBeNull();
  });

  it('keeps native approval-gated tool calls blocked instead of returning a deferred receipt', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    expect(
      service.resolveToolResponseSoftTimeoutMillis('p1_terminal', {
        action: 'type',
        text: 'git push origin master',
        x_aglit_ai_risk_score: 90,
        x_aglit_ai_approval_request: 'Approve pushing the commit to origin/master?',
      })
    ).toBeNull();
    expect(
      service.resolveToolTimeoutMillis(null, 'p1_terminal', {
        action: 'type',
        x_aglit_ai_risk_score: 80,
        x_aglit_ai_approval_request: 'Approve this terminal command?',
      })
    ).toBeNull();
  });

  it('bounds recovery for ordinary deferred tools so exact executions cannot drain forever', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    expect(
      service.resolveDeferredToolRecoveryTimeoutMillis(
        'p1_terminal',
        { action: 'type' },
        null,
        10_000
      )
    ).toBe(45_000);
  });

  it('allows agent-paced browser typing without a fixed deferred deadline while honoring explicit hard limits', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    expect(service.resolveDeferredToolRecoveryTimeoutMillis('p1_browser', { action: 'type_text', typingDelayMs: 100 }, null, 10_000)).toBeNull();
    expect(service.resolveDeferredToolRecoveryTimeoutMillis('p1_browser', { action: 'type_text' }, 60_000, 10_000)).toBe(50_000);
    expect(service.resolveDeferredToolRecoveryTimeoutMillis('p1_browser', { action: 'view' }, null, 10_000)).toBe(45_000);
  });

  it('gives proof-backed todo completion a longer but still bounded recovery budget', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    expect(
      service.resolveDeferredToolRecoveryTimeoutMillis(
        'p1_todo',
        { action: 'mark_done', proof: { assetUri: '/session-assets/agent/session/proof.png' } },
        null,
        10_000
      )
    ).toBe(300_000);
    expect(
      service.resolveDeferredToolRecoveryTimeoutMillis(
        'p1_todo',
        { action: 'mark_done', cancelledType: 'no_longer_needed' },
        null,
        10_000
      )
    ).toBe(45_000);
  });

  it('delivers a proof-backed todo result once after 45 seconds and cancels a truly stuck review', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const agent = service.registerEphemeralAgent({
      id: 'slow-proof-agent',
      name: 'Slow proof agent',
      systemPrompt: 'Test agent.',
      toolIds: ['p1_todo'],
    });
    const originalExecuteTool = harness.toolsProviderService.executeTool.bind(
      harness.toolsProviderService
    );
    let resolveReview: ((value: any) => void) | undefined;
    const executeToolSpy = jest
      .spyOn(harness.toolsProviderService, 'executeTool')
      .mockImplementation((toolId, args, context) => {
        if (toolId !== 'p1_todo') return originalExecuteTool(toolId, args, context);
        return new Promise(resolve => {
          resolveReview = resolve;
        });
      });
    jest.spyOn(service, 'resolveToolResponseSoftTimeoutMillis').mockReturnValue(10);
    const logResultSpy = jest.spyOn(service, 'logToolExecution').mockResolvedValue(undefined);
    const realSetTimeout = global.setTimeout;
    jest
      .spyOn(global, 'setTimeout')
      .mockImplementation(((handler: any, timeout?: number, ...args: any[]) =>
        realSetTimeout(
          handler,
          timeout === 300_000 ? 100 : timeout,
          ...args
        )) as typeof setTimeout);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'slow-proof-timeout-'));

    const request = (executionId: string, sessionId: string): any => {
      const sessionPath = path.join(tmpRoot, sessionId);
      fs.mkdirSync(sessionPath, { recursive: true });
      return {
        params: { agentId: agent.id },
        body: {
          id: `rpc-${executionId}`,
          _meta: { sessionId, sessionPath, requestedToolExecutionId: executionId },
          params: {
            name: 'p1_todo',
            arguments: {
              action: 'mark_done',
              todoId: 'todo-proof',
              proof: { assetUri: `/session-assets/${agent.id}/${sessionId}/proof.png` },
              completionSummary: 'The inspected proof demonstrates completion.',
              x_aglit_ai_tool_reason: 'Complete proof todo',
              x_aglit_ai_risk_score: 10,
            },
          },
        },
        headers: {},
        get: jest.fn().mockReturnValue(undefined),
      };
    };

    try {
      const firstExecutionId = 'slow-proof-completes';
      const { res, state } = buildMockResponse();
      const pending = service.executeAgentTool(
        request(firstExecutionId, 'slow-proof-session'),
        res
      );
      await pending;
      expect(state.payload?.result?._meta?.deferred).toBe(true);
      expect(JSON.parse(state.payload.result.content[0].text).recoveryTimeoutMs).toBe(300_000);

      await new Promise(resolve => realSetTimeout(resolve, 46));
      expect(
        logResultSpy.mock.calls.filter(
          call => (call[5] as any)?.toolExecutionId === firstExecutionId
        )
      ).toHaveLength(0);

      resolveReview?.({ content: [{ type: 'text', text: 'reviewed' }], isError: false });
      await new Promise(resolve => realSetTimeout(resolve, 5));
      expect(
        logResultSpy.mock.calls.filter(
          call => (call[5] as any)?.toolExecutionId === firstExecutionId
        )
      ).toHaveLength(1);
      expect(executeToolSpy.mock.calls.filter(([toolId]) => toolId === 'p1_todo')).toHaveLength(1);

      const stuckExecutionId = 'slow-proof-stuck';
      resolveReview = undefined;
      const stuckResponse = buildMockResponse();
      const stuck = service.executeAgentTool(
        request(stuckExecutionId, 'stuck-proof-session'),
        stuckResponse.res
      );
      await stuck;
      await new Promise(resolve => realSetTimeout(resolve, 80));
      expect(
        logResultSpy.mock.calls.filter(
          call => (call[5] as any)?.toolExecutionId === stuckExecutionId
        )
      ).toHaveLength(0);
      await new Promise(resolve => realSetTimeout(resolve, 30));
      expect(
        logResultSpy.mock.calls.filter(
          call => (call[5] as any)?.toolExecutionId === stuckExecutionId
        )
      ).toHaveLength(1);
    } finally {
      jest.restoreAllMocks();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 15_000);
});
