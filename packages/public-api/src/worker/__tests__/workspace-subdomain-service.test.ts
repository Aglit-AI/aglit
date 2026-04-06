import type { KVNamespace } from '@cloudflare/workers-types';
import { describe, expect, it } from '@jest/globals';
import { WorkspaceSubdomainService } from '../../core/services/workspace-subdomain-service';
import { createInMemoryKV } from './helpers/in-memory-kv';

describe('WorkspaceSubdomainService', () => {
  it('falls back to forward records when the reverse index is missing and repairs it', async () => {
    const kv = createInMemoryKV() as unknown as KVNamespace;
    const service = new WorkspaceSubdomainService(kv);

    await kv.put(
      'workspace-subdomain:anthropic',
      JSON.stringify({
        subdomain: 'anthropic',
        workspaceId: 'aglref_workspace123',
        deviceId: 'device123',
        createdAt: '2026-04-02T00:00:00.000Z',
        updatedAt: '2026-04-02T00:00:00.000Z',
        actorEmail: 'allen@aglit.ai',
      })
    );

    const record = await service.getByWorkspaceId('aglref_workspace123');

    expect(record).toEqual({
      subdomain: 'anthropic',
      workspaceId: 'aglref_workspace123',
      deviceId: 'device123',
      createdAt: '2026-04-02T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      actorEmail: 'allen@aglit.ai',
    });
    expect(await kv.get('workspace-subdomain-by-workspace:aglref_workspace123')).toBe('anthropic');
  });
});
