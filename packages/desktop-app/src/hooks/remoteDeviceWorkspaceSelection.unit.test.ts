import { matchRemoteRoute } from '../config/remote-route-paths';

import {
  hasExplicitRemoteDeviceRoute,
  resolveRemoteDeviceSelectionAfterRefresh,
  resolveRemoteManagedWorkspaceReference,
  resolveRemoteEmployeeSelectionView,
  resolveRemoteWorkspaceDeviceId,
  selectRemoteDeviceMetadataCandidates,
} from './remoteDeviceWorkspaceSelection';

describe('explicit employee routing during device recovery', () => {
  it.each(['tasks', 'chats/session-123', 'chats'])(
    'protects the canonical %s device route without a workspace from fallback navigation',
    suffix => {
      const route = matchRemoteRoute(`/employees/miki-device/${suffix}`);
      expect(route.workspaceId).toBeNull();
      expect(hasExplicitRemoteDeviceRoute(route)).toBe(true);
    }
  );

  it('allows automatic selection only for an entry without an explicit matched device', () => {
    expect(hasExplicitRemoteDeviceRoute({ matched: true, deviceId: null })).toBe(false);
    expect(hasExplicitRemoteDeviceRoute({ matched: false, deviceId: 'miki-device' })).toBe(false);
    expect(hasExplicitRemoteDeviceRoute(null)).toBe(false);
  });

  it('retains the routed device when a refresh temporarily returns only another employee', () => {
    expect(
      resolveRemoteDeviceSelectionAfterRefresh({
        routeDeviceId: 'miki-device',
        currentDeviceId: 'agle-device',
        devices: [{ deviceId: 'agle-device' }],
      })
    ).toBe('miki-device');
  });

  it('retains ordinary selection and first-device fallback on unscoped entry', () => {
    const devices = [{ deviceId: 'agle-device' }, { deviceId: 'miki-device' }];
    expect(
      resolveRemoteDeviceSelectionAfterRefresh({ currentDeviceId: 'miki-device', devices })
    ).toBe('miki-device');
    expect(
      resolveRemoteDeviceSelectionAfterRefresh({ preferredDeviceId: 'miki-device', devices })
    ).toBe('miki-device');
    expect(resolveRemoteDeviceSelectionAfterRefresh({ currentDeviceId: 'missing', devices })).toBe(
      'agle-device'
    );
  });
});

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

import { resolveRemoteWorkspaceAuthReference } from './remoteDeviceWorkspaceSelection';
it('keeps the explicit recent-chat team for employee route authentication', () => {
  expect(resolveRemoteWorkspaceAuthReference(' other-team ', 'milly-team', true)).toBe(
    'other-team'
  );
  expect(resolveRemoteWorkspaceAuthReference(null, 'milly-team', true)).toBeNull();
  expect(resolveRemoteWorkspaceAuthReference(null, 'milly-team', false)).toBe('milly-team');
});
