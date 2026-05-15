/// <reference types="jest" />
import { describe, expect, it } from '@jest/globals';
import { ReadableStream } from 'node:stream/web';

(globalThis as { ReadableStream?: typeof globalThis.ReadableStream }).ReadableStream =
  ReadableStream as typeof globalThis.ReadableStream;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { __testOnly__ } = require('./remote-api-access-security-middleware');

describe('remote-api-access-security-middleware workspace email session identity', () => {
  it('extracts an explicit agentId from the request body metadata', () => {
    expect(
      __testOnly__.extractExplicitBodyAgentId({
        body: {
          _aglitEncrypted: true,
          agentId: ' aglit-lucas-agent ',
          ciphertext: '...',
        },
      })
    ).toBe('aglit-lucas-agent');
  });

  it('extracts device and workspace ids from scoped remote browser routes', () => {
    expect(
      __testOnly__.extractScopedRemoteBrowserRouteIds(
        '/devices/device_123/workspaces/workspace_456/chats/session_789?agentId=ignored'
      )
    ).toEqual({
      deviceId: 'device_123',
      workspaceId: 'workspace_456',
    });
  });

  it('normalizes local workspace reference prefixes in scoped remote browser routes', () => {
    expect(
      __testOnly__.extractScopedRemoteBrowserRouteIds(
        '/devices/device_123/workspaces/aglref_workspace_456/chats'
      ).workspaceId
    ).toBe('workspace_456');
  });

  it('trusts the workspace session email when workspace scope matches and no duplicate header is provided', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'email',
          authenticatedEmail: 'Test@Anthropic.com',
          aglitAccess: {
            workspaceId: 'ws_workspace_1',
          },
        },
        requestedWorkspaceId: 'ws_workspace_1',
        requestedRemoteUserEmail: null,
      })
    ).toBe('test@anthropic.com');
  });

  it('rejects the session when the requested workspace does not match', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'email',
          authenticatedEmail: 'test@anthropic.com',
          aglitAccess: {
            workspaceId: 'ws_workspace_2',
          },
        },
        requestedWorkspaceId: 'ws_workspace_1',
        requestedRemoteUserEmail: null,
      })
    ).toBeNull();
  });

  it('rejects the session when a conflicting remote user email is supplied', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'email',
          authenticatedEmail: 'test@anthropic.com',
          aglitAccess: {
            workspaceId: 'ws_workspace_1',
          },
        },
        requestedWorkspaceId: 'ws_workspace_1',
        requestedRemoteUserEmail: 'other@anthropic.com',
      })
    ).toBeNull();
  });

  it('rejects non-email auth sessions', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'api_key',
          authenticatedEmail: 'test@anthropic.com',
          aglitAccess: {
            workspaceId: 'ws_workspace_1',
          },
        },
        requestedWorkspaceId: 'ws_workspace_1',
        requestedRemoteUserEmail: null,
      })
    ).toBeNull();
  });
});
