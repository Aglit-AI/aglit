/// <reference types="jest" />
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockCloudflareURLToAgent = jest.fn() as jest.Mock;
const mockSubdomainHashToAgent = jest.fn() as jest.Mock;

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn(() => ({
      cloudflareURLToAgent: mockCloudflareURLToAgent,
      subdomainHashToAgent: mockSubdomainHashToAgent,
    })),
    isRegistered: jest.fn(() => true),
  },
}));

jest.mock('../config/remote-config', () => ({
  getRemoteInfraConfig: () => ({
    domainRoot: 'aglit.ai',
    tunnelProviderId: 'trycloudflare',
    features: {
      tunnelsEnabled: true,
    },
  }),
}));

import { createSubdomainResolver, getResolvedAgentId } from './subdomain-resolver-middleware';

describe('getResolvedAgentId', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('prefers x-forwarded-host over host for external workspace requests', async () => {
    mockSubdomainHashToAgent.mockResolvedValue({ id: 'root-agent' });

    const req = {
      resolvedAgent: undefined,
      get: (header: string) => {
        const normalized = header.toLowerCase();
        if (normalized === 'x-forwarded-host') {
          return 'anthropic.aglit.ai';
        }
        if (normalized === 'host') {
          return 'communities-rice-sys-moss.trycloudflare.com';
        }
        return undefined;
      },
    } as any;

    await expect(getResolvedAgentId(req)).resolves.toBe('root-agent');
    expect(mockSubdomainHashToAgent).toHaveBeenCalledWith('anthropic');
    expect(mockCloudflareURLToAgent).not.toHaveBeenCalled();
  });

  it('does not resolve the canonical app host as a vanity subdomain', async () => {
    const req = {
      resolvedAgent: undefined,
      get: (header: string) => {
        const normalized = header.toLowerCase();
        if (normalized === 'x-forwarded-host') {
          return 'console.aglit.ai';
        }
        return undefined;
      },
    } as any;

    await expect(getResolvedAgentId(req)).resolves.toBeNull();
    expect(mockSubdomainHashToAgent).not.toHaveBeenCalled();
    expect(mockCloudflareURLToAgent).not.toHaveBeenCalled();
  });

  it('falls back to root-agent for workspace vanity hosts when no chat subdomain mapping exists', async () => {
    mockSubdomainHashToAgent.mockResolvedValue(null);

    const req = {
      resolvedAgent: undefined,
      originalUrl: '/remote-access/api/auth?workspaceId=workspace123&deviceId=device123',
      query: {
        workspaceId: 'workspace123',
      },
      get: (header: string) => {
        const normalized = header.toLowerCase();
        if (normalized === 'x-forwarded-host') {
          return 'meridian.aglit.ai';
        }
        if (normalized === 'host') {
          return 'owner-tunnel.trycloudflare.com';
        }
        return undefined;
      },
    } as any;

    await expect(getResolvedAgentId(req)).resolves.toBe('root-agent');
    expect(mockSubdomainHashToAgent).toHaveBeenCalledWith('meridian');
    expect(mockCloudflareURLToAgent).not.toHaveBeenCalled();
  });

  it('falls back to root-agent for workspace-scoped trycloudflare hosts without an agent mapping', async () => {
    mockCloudflareURLToAgent.mockResolvedValue(null);

    const req = {
      resolvedAgent: undefined,
      originalUrl: '/remote-access/api/auth?workspaceId=workspace123&deviceId=device123',
      query: {
        workspaceId: 'workspace123',
      },
      get: (header: string) => {
        const normalized = header.toLowerCase();
        if (normalized === 'host') {
          return 'owner-tunnel.trycloudflare.com';
        }
        return undefined;
      },
    } as any;

    await expect(getResolvedAgentId(req)).resolves.toBe('root-agent');
    expect(mockCloudflareURLToAgent).toHaveBeenCalledWith('owner-tunnel.trycloudflare.com');
  });

  it('prefers x-aglit-original-host over x-forwarded-host for workspace vanity requests', async () => {
    mockSubdomainHashToAgent.mockResolvedValue(null);

    const req = {
      resolvedAgent: undefined,
      originalUrl: '/remote-access/api/auth?workspaceId=workspace123&deviceId=device123',
      query: {
        workspaceId: 'workspace123',
      },
      get: (header: string) => {
        const normalized = header.toLowerCase();
        if (normalized === 'x-aglit-original-host') {
          return 'meridian.aglit.ai';
        }
        if (normalized === 'x-forwarded-host') {
          return 'owner-tunnel.trycloudflare.com';
        }
        if (normalized === 'host') {
          return 'owner-tunnel.trycloudflare.com';
        }
        return undefined;
      },
    } as any;

    await expect(getResolvedAgentId(req)).resolves.toBe('root-agent');
    expect(mockSubdomainHashToAgent).toHaveBeenCalledWith('meridian');
    expect(mockCloudflareURLToAgent).not.toHaveBeenCalled();
  });
});

describe('createSubdomainResolver', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('sets req.resolvedAgent to root-agent for workspace vanity hosts without a chat subdomain mapping', async () => {
    mockSubdomainHashToAgent.mockResolvedValue(null);

    const middleware = createSubdomainResolver({ allowLocalhost: true });
    const req = {
      method: 'GET',
      path: '/remote-access/api/auth',
      originalUrl: '/remote-access/api/auth?workspaceId=workspace123&deviceId=device123',
      query: {
        workspaceId: 'workspace123',
      },
      headers: {},
      get: (header: string) => {
        const normalized = header.toLowerCase();
        if (normalized === 'x-forwarded-host') {
          return 'meridian.aglit.ai';
        }
        if (normalized === 'host') {
          return 'owner-tunnel.trycloudflare.com';
        }
        return undefined;
      },
    } as any;
    const res = {
      setHeader: jest.fn(),
    } as any;
    const next = jest.fn();

    await middleware(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.resolvedAgent).toEqual({
      agentId: 'root-agent',
      subdomainHash: 'meridian',
      isVerified: true,
    });
  });
});
