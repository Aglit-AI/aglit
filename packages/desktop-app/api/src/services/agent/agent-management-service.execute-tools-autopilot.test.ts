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
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';

describe('AgentManagementService execute_tools child approval + autopilot', () => {
  it('bypasses execute_tools child approval checks when session auto-approve is enabled', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const sessionId = `execute-tools-autopilot-${Date.now().toString(36)}`;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-execute-tools-autopilot-'));
    const sessionPath = path.join(tempRoot, 'agents', 'root-agent', 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ autoApproveTools: true }),
      'utf-8'
    );
    service.storageManager = {
      getFullFilePath: () => sessionPath,
    };

    const getAgentSpy = jest.spyOn(service, 'getAgent');

    const autoApproved = await service.executeToolsChildRequiresApproval({
      agentId: 'root-agent',
      sessionId,
      toolName: 'custom_web_reuters',
      args: { action: 'latest_news' },
    });

    expect(autoApproved).toBe(false);
    expect(getAgentSpy).not.toHaveBeenCalled();

    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ autoApproveTools: false }),
      'utf-8'
    );
    const requiresApproval = await service.executeToolsChildRequiresApproval({
      agentId: 'root-agent',
      sessionId,
      toolName: 'custom_web_reuters',
      args: { action: 'latest_news' },
    });

    expect(typeof requiresApproval).toBe('boolean');
    expect(requiresApproval).toBe(true);
  });
});
