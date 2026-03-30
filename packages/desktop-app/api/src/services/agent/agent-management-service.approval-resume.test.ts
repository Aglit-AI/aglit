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
import type { PendingApprovalEntry } from './paused-tool-service';

describe('AgentManagementService approval resume handling', () => {
  it('resumes approved background tool executions when no live SSE response exists', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const triggerSessionResumeSpy = jest
      .spyOn(service, 'triggerSessionResume')
      .mockResolvedValue(undefined);
    jest.spyOn(service, 'isSessionProviderActive').mockReturnValue(true);
    jest.spyOn(service, 'logToolExecution').mockResolvedValue(undefined);

    const pendingEntry: PendingApprovalEntry = {
      id: 'approval-resume-no-sse',
      agentId: 'root-agent',
      toolName: 'p1_memory',
      presentation: {
        resolvedToolId: 'p1_memory',
        displayName: 'Memory',
      },
      arguments: {
        action: 'search',
        query: 'gmail approval resume',
      },
      sessionId: 'task-approval-resume-test',
      sessionPath: '/tmp/task-approval-resume-test',
      requestedAt: new Date().toISOString(),
      status: 'pending',
      message: 'Reading the workspace after approval',
    };

    service.toolApprovalService.registerPendingApproval(pendingEntry);

    const result = await service.approvePendingTool('root-agent', pendingEntry.id);

    expect(result.content?.[0]?.type).toBe('text');
    expect(result.content?.[0]?.text).toContain('Tool execution started in background');

    await new Promise(resolve => setTimeout(resolve, 25));

    expect(triggerSessionResumeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'root-agent',
        sessionId: pendingEntry.sessionId,
        sessionPath: pendingEntry.sessionPath,
        toolName: 'p1_memory',
      })
    );
  });

  it('resumes approved background tool executions when a stale SSE response exists but the provider is inactive', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const triggerSessionResumeSpy = jest
      .spyOn(service, 'triggerSessionResume')
      .mockResolvedValue(undefined);
    jest.spyOn(service, 'isSessionProviderActive').mockReturnValue(false);
    jest.spyOn(service, 'logToolExecution').mockResolvedValue(undefined);

    const pendingEntry: PendingApprovalEntry = {
      id: 'approval-resume-stale-sse',
      agentId: 'root-agent',
      toolName: 'p1_memory',
      presentation: {
        resolvedToolId: 'p1_memory',
        displayName: 'Memory',
      },
      arguments: {
        action: 'search',
        query: 'gmail stale sse resume',
      },
      sessionId: 'task-approval-resume-stale-sse',
      sessionPath: '/tmp/task-approval-resume-stale-sse',
      requestedAt: new Date().toISOString(),
      status: 'pending',
      message: 'Reading the workspace after approval with stale SSE',
    };

    service.toolApprovalService.registerPendingApproval(pendingEntry);

    const writes: string[] = [];
    const fakeResponse = {
      writableEnded: false,
      write: jest.fn((chunk: string) => {
        writes.push(chunk);
        return true;
      }),
      end: jest.fn(() => {
        fakeResponse.writableEnded = true;
      }),
    };
    service.sseResponseRegistry.set(pendingEntry.id, fakeResponse);

    const result = await service.approvePendingTool('root-agent', pendingEntry.id);

    expect(result.content?.[0]?.type).toBe('text');
    expect(result.content?.[0]?.text).toContain('Tool execution started in background');

    await new Promise(resolve => setTimeout(resolve, 25));

    expect(fakeResponse.write).toHaveBeenCalled();
    expect(writes.some(chunk => chunk.includes('"type":"tool_complete"'))).toBe(true);
    expect(triggerSessionResumeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'root-agent',
        sessionId: pendingEntry.sessionId,
        sessionPath: pendingEntry.sessionPath,
        toolName: 'p1_memory',
      })
    );
  });
});
