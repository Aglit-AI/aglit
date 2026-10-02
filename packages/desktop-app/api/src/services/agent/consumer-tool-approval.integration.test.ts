/// <reference types="jest" />
/** @jest-environment node */
import 'reflect-metadata';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import * as fs from 'node:fs';
if (!(globalThis as any).ReadableStream) (globalThis as any).ReadableStream = ReadableStream;
if (!(globalThis as any).MessagePort) (globalThis as any).MessagePort = MessagePort;
if (!(globalThis as any).MessageChannel) (globalThis as any).MessageChannel = MessageChannel;
import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';
import { updateSessionAgentMode, readSessionConfig } from '../chat/chat-history-service';
import { resolveSessionPath } from '../chat/session-path-resolver';
import { setSessionAutoApproveTools } from '../chat/chat-orchestrator-service';

describe('persisted consumer approval enforcement', () => {
  jest.setTimeout(15000);
  it('hydrates the per-chat choice and applies it to batch actions despite legacy autopilot', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    jest
      .spyOn(service, 'getAgent')
      .mockResolvedValue({ id: 'root-agent', toolIdToAgentSpecificToolContext: {} });
    jest
      .spyOn(service.requireToolsProviderService(), 'findTool')
      .mockResolvedValue({ id: 'p1_file', name: 'p1_file', isReadOnly: ['view'] });
    try {
      for (const mode of ['intelligent', 'read_only', 'all'] as const) {
        const sessionId = `consumer-mode-${mode}`;
        const sessionPath = resolveSessionPath(service.storageManager, {
          sessionId,
          agentId: 'root-agent',
        });
        await updateSessionAgentMode(sessionPath, {
          toolApprovalMode: mode,
          autoApproveTools: true,
        });
        setSessionAutoApproveTools(sessionId, true);
        expect(readSessionConfig(sessionPath)?.toolApprovalMode).toBe(mode);
        for (const [action, risk, expected] of [
          ['view', 20, mode === 'all'],
          ['update', 20, mode !== 'intelligent'],
          ['update', 90, true],
        ] as const) {
          expect(
            await service.executeToolsChildRequiresApproval({
              agentId: 'root-agent',
              sessionId,
              toolName: 'p1_file',
              args: { action, x_aglit_ai_risk_score: risk },
            })
          ).toBe(expected);
        }
        setSessionAutoApproveTools(sessionId, false);
      }
    } finally {
      service.backgroundManager.shutdown();
      jest.restoreAllMocks();
      fs.rmSync(harness.storage.userDataPath, { recursive: true, force: true });
    }
  });
});
