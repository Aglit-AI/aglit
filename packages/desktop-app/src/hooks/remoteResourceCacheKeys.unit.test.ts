import {
  buildAgentCacheScope,
  buildAgentListQueryKey,
  buildAgentScopedDetailQueryKey,
  buildWorkspaceReferencesCacheKey,
} from '../utils/remoteResourceCacheKeys';

describe('remote resource cache keys', () => {
  it('isolates agent lists by auth epoch, device, and workspace', () => {
    const firstScope = buildAgentCacheScope({
      remoteEnabled: true,
      authEpoch: 2,
      deviceId: 'device-a',
      workspaceId: 'workspace-a',
    });
    const nextWorkspaceScope = buildAgentCacheScope({
      remoteEnabled: true,
      authEpoch: 2,
      deviceId: 'device-a',
      workspaceId: 'workspace-b',
    });
    const nextAccountScope = buildAgentCacheScope({
      remoteEnabled: true,
      authEpoch: 3,
      deviceId: 'device-a',
      workspaceId: 'workspace-a',
    });

    expect(buildAgentListQueryKey(firstScope)).not.toEqual(
      buildAgentListQueryKey(nextWorkspaceScope)
    );
    expect(buildAgentListQueryKey(firstScope)).not.toEqual(
      buildAgentListQueryKey(nextAccountScope)
    );
    expect(buildAgentScopedDetailQueryKey('root-agent', firstScope)).not.toEqual(
      buildAgentScopedDetailQueryKey('root-agent', nextWorkspaceScope)
    );
  });

  it('keeps local agent keys stable without remote routing context', () => {
    expect(
      buildAgentCacheScope({
        remoteEnabled: false,
        authEpoch: 99,
        deviceId: 'ignored-device',
        workspaceId: 'ignored-workspace',
      })
    ).toEqual(['local']);
  });

  it('isolates workspace snapshots by scope and source mode', () => {
    const base = {
      remoteEnabled: true,
      authEpoch: 4,
      deviceId: 'device-a',
      workspaceId: 'workspace-a',
      includeAllRemoteReferences: false,
      sourceMode: 'code',
    };

    expect(buildWorkspaceReferencesCacheKey(base)).not.toBe(
      buildWorkspaceReferencesCacheKey({ ...base, deviceId: 'device-b' })
    );
    expect(buildWorkspaceReferencesCacheKey(base)).not.toBe(
      buildWorkspaceReferencesCacheKey({ ...base, authEpoch: 5 })
    );
    expect(buildWorkspaceReferencesCacheKey(base)).not.toBe(
      buildWorkspaceReferencesCacheKey({ ...base, sourceMode: 'stored' })
    );
  });
});
