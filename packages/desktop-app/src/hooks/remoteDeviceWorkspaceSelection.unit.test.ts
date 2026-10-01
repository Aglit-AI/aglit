import {
  resolveRemoteManagedWorkspaceReference,
  resolveRemoteEmployeeSelectionView,
  resolveRemoteWorkspaceDeviceId,
  selectRemoteDeviceMetadataCandidates,
} from './remoteDeviceWorkspaceSelection';

describe('routed employee workspace metadata', () => {
  const devices = [
    { deviceId: 'agle-device', agentName: 'Agle' },
    { deviceId: 'mike-device', agentName: 'Mike' },
  ];

  it('keeps Mike selected on Tasks when cached header and scope still point to Agle', () => {
    const deviceId = resolveRemoteWorkspaceDeviceId({
      routeDeviceId: ' mike-device ',
      headerDeviceId: 'agle-device',
      scopeDeviceId: 'agle-device',
    });
    expect(selectRemoteDeviceMetadataCandidates(devices, deviceId)).toEqual([devices[1]]);
  });

  it('does not display cached Agle metadata while the routed employee hydrates', () => {
    const deviceId = resolveRemoteWorkspaceDeviceId({
      routeDeviceId: 'unloaded-device',
      headerDeviceId: 'agle-device',
    });
    expect(selectRemoteDeviceMetadataCandidates(devices, deviceId)).toEqual([]);
  });

  it('preserves header selection without an explicit employee route', () => {
    expect(
      resolveRemoteWorkspaceDeviceId({
        routeDeviceId: ' ',
        headerDeviceId: ' mike-device ',
        scopeDeviceId: 'agle-device',
      })
    ).toBe('mike-device');
  });

  it('uses scoped state only when both route and header selection are absent', () => {
    expect(resolveRemoteWorkspaceDeviceId({ scopeDeviceId: 'mike-device' })).toBe('mike-device');
    expect(resolveRemoteWorkspaceDeviceId({})).toBeNull();
  });
});

describe('selectRemoteDeviceMetadataCandidates', () => {
  const devices = [
    { deviceId: 'agle-device', agentName: 'Agle' },
    { deviceId: 'milly-device', agentName: 'Milly' },
  ];

  it('uses only the selected device when devices share workspace metadata', () => {
    expect(selectRemoteDeviceMetadataCandidates(devices, 'milly-device')).toEqual([devices[1]]);
  });

  it('does not borrow metadata from another device while the selection hydrates', () => {
    expect(selectRemoteDeviceMetadataCandidates(devices, 'loading-device')).toEqual([]);
  });

  it('keeps the legacy scan only when no device is selected', () => {
    expect(selectRemoteDeviceMetadataCandidates(devices, null)).toBe(devices);
  });
});

describe('resolveRemoteManagedWorkspaceReference', () => {
  const device = {
    managedWorkspaces: [
      { workspaceId: 'workspace-agle', slug: 'aglit-workspace' },
      { workspaceId: 'workspace-other', slug: 'other-workspace' },
    ],
  };

  it('uses the first authenticated managed workspace when an employee route omits workspace identity', () => {
    expect(resolveRemoteManagedWorkspaceReference(device, null)).toBe('workspace-agle');
  });

  it('honors a matching authenticated workspace route', () => {
    expect(resolveRemoteManagedWorkspaceReference(device, 'other-workspace')).toBe(
      'workspace-other'
    );
  });

  it('rejects a workspace that is absent from the selected device metadata', () => {
    expect(resolveRemoteManagedWorkspaceReference(device, 'workspace-unknown')).toBeNull();
  });
});

describe('resolveRemoteEmployeeSelectionView', () => {
  it('keeps task navigation on tasks', () => {
    expect(resolveRemoteEmployeeSelectionView('tasks')).toBe('tasks');
  });

  it.each(['home', 'chat', 'new-chat', 'computer', 'terminal'])(
    'routes an employee selected from %s to new chat',
    view => {
      expect(resolveRemoteEmployeeSelectionView(view)).toBe('new-chat');
    }
  );
});
