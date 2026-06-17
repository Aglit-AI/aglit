import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';

import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import { RemoteWorkspaceDeviceSelector } from './RemoteWorkspaceDeviceSelector';

jest.mock('@/config/api', () => ({
  resolveWorkspaceIconUrl: jest.fn((workspaceId: string, iconUrl?: string | null) => {
    return iconUrl || `/workspace-icons/${workspaceId}.png`;
  }),
}));

jest.mock('@faker-js/faker', () => ({
  en: {},
  Faker: class MockFaker {
    seed() {}
    person = {
      fullName: () => 'Test Employee',
    };
  },
}));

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
  it('shows managed workspace employees for Agle even without the legacy Milly tag', async () => {
    const yelpWorkspace = createWorkspace({
      id: '7dff83de916199e88e4d507284eba0d8',
      label: 'Yelp',
      slug: 'yelp-aglit',
      companyId: 'yelp.com',
      companyName: 'Yelp',
      primaryAssistantName: 'Yelly',
    });
    const aglitWorkspace = createWorkspace({
      id: '5c380cb04542b8c3a1d56ae108cd7c7d',
      label: 'Aglit',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      primaryAssistantName: 'Agle',
    });
    const agle = createManagedDevice({
      deviceId: '6274c588cc041450',
      deviceName: 'Agle',
      tags: [],
      managedWorkspaces: [
        {
          workspaceId: yelpWorkspace.id,
          slug: yelpWorkspace.slug,
          companyId: 'yelp.com',
          companyName: 'Yelp',
        },
        {
          workspaceId: aglitWorkspace.id,
          slug: aglitWorkspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [agle],
      workspaces: [yelpWorkspace, aglitWorkspace],
      selectedWorkspaceId: yelpWorkspace.id,
      workspaceDeviceLabels: {
        [yelpWorkspace.id]: 'Yelly',
        [aglitWorkspace.id]: 'Agle',
      },
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(host.textContent).toContain('Employees');
    expect(host.textContent).toContain('Yelly');
    expect(host.textContent).toContain('Agle');

    await cleanup();
  });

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

  it('does not let partial Demo Mac managed workspace metadata hide other employees', async () => {
    const aglitWorkspace = createWorkspace({
      id: '5c380cb04542b8c3a1d56ae108cd7c7d',
      label: 'Aglit',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      primaryAssistantName: 'Agle',
    });
    const yelpWorkspace = createWorkspace({
      id: '7dff83de916199e88e4d507284eba0d8',
      label: 'Yelp',
      slug: 'yelp-aglit',
      companyId: 'yelp.com',
      companyName: 'Yelp',
      primaryAssistantName: 'Yelly',
    });
    const demoMac = createManagedDevice({
      deviceId: '6ff440cb793a8849',
      deviceName: 'Demo Mac',
      tags: ['demo'],
      managedWorkspaces: [
        {
          workspaceId: aglitWorkspace.id,
          slug: aglitWorkspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [demoMac],
      workspaces: [aglitWorkspace, yelpWorkspace],
      selectedDeviceId: demoMac.deviceId,
      selectedWorkspaceId: aglitWorkspace.id,
      workspaceDeviceLabels: {
        [aglitWorkspace.id]: 'Agle',
        [yelpWorkspace.id]: 'Yelly',
      },
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(host.textContent).toContain('Employees');
    expect(host.textContent).toContain('Agle');
    expect(host.textContent).toContain('Yelly');

    await cleanup();
  });

  it('uses device names when multiple managed devices share the same workspace', async () => {
    const aglitWorkspace = createWorkspace({
      id: '5c380cb04542b8c3a1d56ae108cd7c7d',
      label: 'Aglit',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      primaryAssistantName: 'Agle',
    });
    const agle = createManagedDevice({
      deviceId: '6274c588cc041450',
      deviceName: 'Agle',
      tags: ['dev-box'],
      managedWorkspaces: [
        {
          workspaceId: aglitWorkspace.id,
          slug: aglitWorkspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    const iris = createManagedDevice({
      deviceId: '7ff0961a4b103a28',
      deviceName: 'Iris',
      tags: ['canary', 'iris'],
      managedWorkspaces: [
        {
          workspaceId: aglitWorkspace.id,
          slug: aglitWorkspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [agle, iris],
      workspaces: [aglitWorkspace],
      selectedWorkspaceId: aglitWorkspace.id,
      workspaceDeviceLabels: {
        [aglitWorkspace.id]: 'Agle',
      },
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(host.textContent).toContain('Employees');
    expect(host.textContent).toContain('Agle');
    expect(host.textContent).toContain('Iris');

    await cleanup();
  });
});
