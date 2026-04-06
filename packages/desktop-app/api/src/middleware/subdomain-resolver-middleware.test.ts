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

import { getResolvedAgentId } from './subdomain-resolver-middleware';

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
          return 'aglit.aglit.ai';
        }
        if (normalized === 'host') {
          return 'communities-rice-sys-moss.trycloudflare.com';
        }
        return undefined;
      },
    } as any;

    await expect(getResolvedAgentId(req)).resolves.toBe('root-agent');
    expect(mockSubdomainHashToAgent).toHaveBeenCalledWith('aglit');
    expect(mockCloudflareURLToAgent).not.toHaveBeenCalled();
  });
});
