import {
  resolveRemoteManagedWorkspaceReference,
  resolveRemoteEmployeeSelectionView,
  selectRemoteDeviceMetadataCandidates,
} from './remoteDeviceWorkspaceSelection';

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
