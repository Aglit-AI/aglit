import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';

import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { jest } from '@jest/globals';

import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import { RemoteEmployeeSelector } from './RemoteEmployeeSelector';

export const renderSelector = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    rerender: async (nextElement: ReactElement) => {
      await act(async () => {
        root.render(nextElement);
      });
    },
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

export const createWorkspace = (
  overrides: Partial<AglitWorkspace> & Pick<AglitWorkspace, 'id' | 'label'>
): AglitWorkspace => ({
  id: overrides.id,
  label: overrides.label,
  slug: overrides.slug,
  scopeType: overrides.scopeType ?? 'company',
  scopeId: overrides.scopeId,
  companyId: overrides.companyId,
  organizationId: overrides.organizationId,
  teamId: overrides.teamId,
  companyName: overrides.companyName,
  organizationName: overrides.organizationName,
  teamName: overrides.teamName,
  companyLogoUrl: overrides.companyLogoUrl,
  remoteAccessAllowedEmailPatterns: overrides.remoteAccessAllowedEmailPatterns,
  websiteBranding: overrides.websiteBranding,
  primaryAssistantAgentId: overrides.primaryAssistantAgentId ?? 'root-agent',
  primaryAssistantName: overrides.primaryAssistantName ?? overrides.label,
  primaryAssistantShortDescription: overrides.primaryAssistantShortDescription ?? '',
  primaryAssistantExamplePhrases: overrides.primaryAssistantExamplePhrases ?? [],
});

export const createManagedDevice = (
  overrides: Partial<RemoteHeaderDeviceOption> &
    Pick<RemoteHeaderDeviceOption, 'deviceId' | 'deviceName'>
): RemoteHeaderDeviceOption => ({
  deviceId: overrides.deviceId,
  deviceName: overrides.deviceName,
  employeeTeam: overrides.employeeTeam,
  attachedDevices: overrides.attachedDevices,
  registrationType: overrides.registrationType ?? 'managed',
  shared: overrides.shared ?? true,
  platform: overrides.platform ?? 'mac',
  enabled: overrides.enabled ?? true,
  isHealthy: overrides.isHealthy ?? true,
  tags: overrides.tags ?? ['milly'],
  lastDesktopFrameUrl: overrides.lastDesktopFrameUrl,
  lastDesktopFrameUpdatedAt: overrides.lastDesktopFrameUpdatedAt,
  managedWorkspaces: overrides.managedWorkspaces,
  agentEmailBoxes: overrides.agentEmailBoxes,
});

export const renderEmployeeSelector = async ({
  devices,
  workspaces,
  selectedDeviceId = devices[0]?.deviceId ?? '',
  workspaceDeviceLabels,
  workspaceDeviceDescriptions,
  onRefreshDevices,
  onRefresh,
  deferOpenUntilOptionsReady,
}: {
  devices: RemoteHeaderDeviceOption[];
  workspaces: AglitWorkspace[];
  selectedDeviceId?: string;
  workspaceDeviceLabels?: Record<string, string>;
  workspaceDeviceDescriptions?: Record<string, string>;
  onRefreshDevices?: () => Promise<void> | void;
  onRefresh?: () => Promise<void> | void;
  deferOpenUntilOptionsReady?: boolean;
}) =>
  renderSelector(
    <RemoteEmployeeSelector
      devices={devices}
      selectedDeviceId={selectedDeviceId}
      onRefreshDevices={onRefreshDevices}
      onSelectDevice={jest.fn()}
      workspaces={workspaces}
      onRefresh={onRefresh}
      workspaceDeviceLabels={workspaceDeviceLabels}
      workspaceDeviceDescriptions={workspaceDeviceDescriptions}
      deferOpenUntilOptionsReady={deferOpenUntilOptionsReady}
    />
  );
