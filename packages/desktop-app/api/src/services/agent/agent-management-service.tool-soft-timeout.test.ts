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

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';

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
});
