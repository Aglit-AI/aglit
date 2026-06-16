import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';

import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import { RemoteWorkspaceDeviceSelector } from './RemoteWorkspaceDeviceSelector';

const renderSelector = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

const createWorkspace = (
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

const createManagedDevice = (
  overrides: Partial<RemoteHeaderDeviceOption> &
    Pick<RemoteHeaderDeviceOption, 'deviceId' | 'deviceName'>
): RemoteHeaderDeviceOption => ({
  deviceId: overrides.deviceId,
  deviceName: overrides.deviceName,
  registrationType: overrides.registrationType ?? 'managed',
  shared: overrides.shared ?? true,
  platform: overrides.platform ?? 'mac',
  enabled: overrides.enabled ?? true,
  isHealthy: overrides.isHealthy ?? true,
  tags: overrides.tags ?? ['milly'],
  managedWorkspaces: overrides.managedWorkspaces,
  agentEmailBoxes: overrides.agentEmailBoxes,
});

const renderEmployeeSelector = async ({
  devices,
  workspaces,
  selectedDeviceId = devices[0]?.deviceId ?? '',
  selectedWorkspaceId = workspaces[0]?.id ?? '',
  workspaceDeviceLabels,
}: {
  devices: RemoteHeaderDeviceOption[];
  workspaces: AglitWorkspace[];
  selectedDeviceId?: string;
  selectedWorkspaceId?: string;
  workspaceDeviceLabels?: Record<string, string>;
}) =>
  renderSelector(
    <RemoteWorkspaceDeviceSelector
      devices={devices}
      selectedDeviceId={selectedDeviceId}
      onSelectDevice={jest.fn()}
      workspaces={workspaces}
      selectedWorkspaceId={selectedWorkspaceId}
      onSelectWorkspace={jest.fn()}
      flattenWorkspaces={true}
      workspaceDeviceLabels={workspaceDeviceLabels}
    />
  );

describe('RemoteWorkspaceDeviceSelector employee options', () => {
  it('does not treat same-company workspaces as eligible for a managed device workspace entry', async () => {
    const salesWorkspace = createWorkspace({
      id: 'demo-sales-workspace',
      label: 'Demo Sales',
      slug: 'demo-sales',
      companyId: 'demo-company',
      companyName: 'Demo',
      primaryAssistantName: 'Sales Assistant',
    });
    const supportWorkspace = createWorkspace({
      id: 'demo-support-workspace',
      label: 'Demo Support',
      slug: 'demo-support',
      companyId: 'demo-company',
      companyName: 'Demo',
      primaryAssistantName: 'Support Assistant',
    });
    const milly = createManagedDevice({
      deviceId: 'demo-milly-mac',
      deviceName: 'Milly',
      managedWorkspaces: [
        {
          workspaceId: salesWorkspace.id,
          slug: salesWorkspace.slug,
          companyId: 'demo-company',
          companyName: 'Demo',
        },
      ],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [milly],
      workspaces: [salesWorkspace, supportWorkspace],
      selectedWorkspaceId: salesWorkspace.id,
      workspaceDeviceLabels: {
        [salesWorkspace.id]: 'Sales Assistant',
        [supportWorkspace.id]: 'Support Assistant',
      },
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(host.textContent).toContain('Employees');
    expect(host.textContent).toContain('Sales Assistant');
    expect(host.textContent).not.toContain('Support Assistant');

    await cleanup();
  });

  it('keeps slug-only managed workspace entries eligible for the matching workspace', async () => {
    const workspace = createWorkspace({
      id: 'workspace-id-from-reference',
      label: 'Demo Recruiting',
      slug: 'demo-recruiting',
      companyId: 'demo-company',
      companyName: 'Demo',
      primaryAssistantName: 'Recruiting Assistant',
    });
    const milly = createManagedDevice({
      deviceId: 'demo-milly-mac',
      deviceName: 'Milly',
      managedWorkspaces: [
        {
          slug: workspace.slug,
          companyId: 'demo-company',
          companyName: 'Demo',
        },
      ],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [milly],
      workspaces: [workspace],
      selectedWorkspaceId: workspace.id,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(host.textContent).toContain('Employees');
    expect(host.textContent).toContain('Recruiting Assistant');

    await cleanup();
  });
});
