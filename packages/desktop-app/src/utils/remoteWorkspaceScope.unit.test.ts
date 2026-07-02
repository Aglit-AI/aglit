import { resolveRemoteWorkspaceScopeId } from './remoteWorkspaceScope';

describe('resolveRemoteWorkspaceScopeId', () => {
  it('keeps an explicit route workspace authoritative over persisted forced selection', () => {
    expect(
      resolveRemoteWorkspaceScopeId({
        routeWorkspaceId: 'iris-workspace',
        remoteScopeWorkspaceId: 'route-scope-workspace',
        forcedReferenceId: 'persisted-aglit-workspace',
      })
    ).toBe('iris-workspace');
  });

  it('falls back to remote scope before forced selection when no route workspace exists', () => {
    expect(
      resolveRemoteWorkspaceScopeId({
        routeWorkspaceId: null,
        remoteScopeWorkspaceId: 'route-scope-workspace',
        forcedReferenceId: 'persisted-aglit-workspace',
      })
    ).toBe('route-scope-workspace');
  });

  it('uses forced selection only when no route or remote scope is available', () => {
    expect(
      resolveRemoteWorkspaceScopeId({
        routeWorkspaceId: ' ',
        remoteScopeWorkspaceId: null,
        forcedReferenceId: 'persisted-aglit-workspace',
      })
    ).toBe('persisted-aglit-workspace');
  });
});
