/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';

import { DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { container } from 'tsyringe';

(globalThis as any).ReadableStream ??= ReadableStream;
(globalThis as any).WritableStream ??= WritableStream;
(globalThis as any).TransformStream ??= TransformStream;
(globalThis as any).MessagePort ??= MessagePort;
(globalThis as any).MessageChannel ??= MessageChannel;

const { TerminalProvider } = require('./terminal-provider') as typeof import('./terminal-provider');

describe('TerminalProvider fallback profile selection', () => {
  beforeEach(() => {
    container.reset();
  });

  it('prefers no-sandbox for agents without an explicit terminal profile', async () => {
    const agentManagementService = {
      getAgent: jest.fn().mockResolvedValue({
        id: 'import6ce4fd8b7a_meridian-lucas',
      }),
    };
    container.registerInstance('AgentManagementService', agentManagementService);

    const terminalProfileService = {
      listProfiles: jest.fn().mockResolvedValue([
        {
          id: 'import71ebe588c4_terminal-profile-aglit-container-sandbox',
          isActive: true,
        },
        {
          id: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
          isActive: false,
        },
      ]),
    };

    const provider = new TerminalProvider(
      terminalProfileService as any,
      {} as any,
      {} as any,
      {} as any
    );

    const profileId = await (provider as any).getTerminalProfileFromAgent({
      agentId: 'import6ce4fd8b7a_meridian-lucas',
    });

    expect(profileId).toBe(DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX);
  });

  it('keeps explicit agent terminal profiles when present', async () => {
    const agentManagementService = {
      getAgent: jest.fn().mockResolvedValue({
        id: 'sandboxed-agent',
        securityConfig: {
          terminalProfileId: 'agent-specific-sandbox',
        },
      }),
    };
    container.registerInstance('AgentManagementService', agentManagementService);

    const terminalProfileService = {
      listProfiles: jest.fn(),
    };

    const provider = new TerminalProvider(
      terminalProfileService as any,
      {} as any,
      {} as any,
      {} as any
    );

    const profileId = await (provider as any).getTerminalProfileFromAgent({
      agentId: 'sandboxed-agent',
    });

    expect(profileId).toBe('agent-specific-sandbox');
    expect(terminalProfileService.listProfiles).not.toHaveBeenCalled();
  });
});
