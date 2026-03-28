/// <reference types="jest" />
/** @jest-environment node */
import { describe, expect, it } from '@jest/globals';
import type { AgentConfig } from '@aglit-ai/types';
import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream ??= ReadableStream;
(globalThis as any).WritableStream ??= WritableStream;
(globalThis as any).TransformStream ??= TransformStream;
(globalThis as any).MessagePort ??= MessagePort;
(globalThis as any).MessageChannel ??= MessageChannel;

const { AgentSyncService } =
  require('./agent-sync-service') as typeof import('./agent-sync-service');

function createService(): AgentSyncService {
  return new AgentSyncService(
    {} as any, // AgentManagementService
    {} as any, // BrowserProfileService
    {} as any, // TerminalProfileService
    {} as any, // DesktopAppProfileService
    {} as any, // LocalToolsProviderService
    {} as any // StorageManager
  );
}

describe('AgentSyncService imports', () => {
  it('keeps imported agent and profile IDs unchanged', () => {
    const service = createService() as any;

    const sourceAgent = {
      id: 'aglit-cloudflare-security-agent',
      name: 'Ethan',
      securityConfig: {
        browserProfileId: 'aglit-browser-cloudflare-restricted',
        terminalProfileId: 'aglit-terminal-cloudflare-sandbox',
        desktopAppProfileId: 'aglit-desktop-cloudflare-browser-only',
      },
      remoteMcpEnabled: true,
      remotePublicChatEnabled: true,
    } as AgentConfig;

    const sanitized = service.sanitizeAgentForImport(sourceAgent, {
      agentId: 'public-agent-123',
      sourceUrl: 'https://store.aglit.ai/agents/public-agent-123',
    });

    expect(sanitized.id).toBe(sourceAgent.id);
    expect(sanitized.name).toBe('Ethan');
    expect(sanitized.securityConfig?.browserProfileId).toBe(
      sourceAgent.securityConfig?.browserProfileId
    );
    expect(sanitized.securityConfig?.terminalProfileId).toBe(
      sourceAgent.securityConfig?.terminalProfileId
    );
    expect(sanitized.securityConfig?.desktopAppProfileId).toBe(
      sourceAgent.securityConfig?.desktopAppProfileId
    );
    expect(sanitized.remoteMcpEnabled).toBe(false);
    expect(sanitized.remotePublicChatEnabled).toBe(false);
    expect(sanitized.importSource?.agentId).toBe('public-agent-123');
  });
});
