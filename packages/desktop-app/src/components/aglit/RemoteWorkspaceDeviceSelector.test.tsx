import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';

import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import { RemoteWorkspaceDeviceSelector } from './RemoteWorkspaceDeviceSelector';

jest.mock('@/config/api', () => ({
  buildRemoteAccessViewPath: jest.fn(
    (deviceId: string, _workspaceId: string, options?: { page?: string }) =>
      `/employees/${deviceId}/${options?.page === 'tasks' ? 'tasks' : 'chats'}`
  ),
  resolveWorkspaceIconUrl: jest.fn((workspaceId: string, iconUrl?: string | null) => {
    return iconUrl || `/workspace-icons/${workspaceId}.png`;
  }),
}));

jest.mock('@/components/shared/SecureMedia', () => ({
  SecureImage: ({
    src,
    alt,
    className,
    draggable,
    onLoad,
    onError,
  }: {
    src: string;
    alt?: string;
    className?: string;
    draggable?: boolean;
    onLoad?: () => void;
    onError?: () => void;
  }) => (
    <img
      src={src}
      alt={alt ?? ''}
      className={className}
      draggable={draggable}
      onLoad={onLoad}
      onError={onError}
    />
  ),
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

const renderEmployeeSelector = async ({
  devices,
  workspaces,
  selectedDeviceId = devices[0]?.deviceId ?? '',
  selectedWorkspaceId = workspaces[0]?.id ?? '',
  workspaceDeviceLabels,
  workspaceDeviceDescriptions,
  onRefreshDevices,
  onRefresh,
  onSelectDeviceWorkspace,
  deferOpenUntilOptionsReady,
}: {
  devices: RemoteHeaderDeviceOption[];
  workspaces: AglitWorkspace[];
  selectedDeviceId?: string;
  selectedWorkspaceId?: string;
  workspaceDeviceLabels?: Record<string, string>;
  workspaceDeviceDescriptions?: Record<string, string>;
  onRefreshDevices?: () => Promise<void> | void;
  onRefresh?: () => Promise<void> | void;
  onSelectDeviceWorkspace?: (deviceId: string, workspaceId: string) => void;
  deferOpenUntilOptionsReady?: boolean;
}) =>
  renderSelector(
    <RemoteWorkspaceDeviceSelector
      devices={devices}
      selectedDeviceId={selectedDeviceId}
      onRefreshDevices={onRefreshDevices}
      onSelectDevice={jest.fn()}
      workspaces={workspaces}
      selectedWorkspaceId={selectedWorkspaceId}
      onSelectWorkspace={jest.fn()}
      onSelectDeviceWorkspace={onSelectDeviceWorkspace}
      onRefresh={onRefresh}
      flattenWorkspaces={true}
      workspaceDeviceLabels={workspaceDeviceLabels}
      workspaceDeviceDescriptions={workspaceDeviceDescriptions}
      deferOpenUntilOptionsReady={deferOpenUntilOptionsReady}
    />
  );

describe('RemoteWorkspaceDeviceSelector employee options', () => {
  it('keeps connection progress visible after the selected route updates until runtime is ready', async () => {
    const workspace = createWorkspace({ id: 'squad', label: 'Squad' });
    const devices = [
      createManagedDevice({ deviceId: 'mike', deviceName: 'Mike' }),
      createManagedDevice({ deviceId: 'agle', deviceName: 'Agle' }),
    ];
    const selector = (deviceId: string, selectionPending: boolean) => (
      <RemoteWorkspaceDeviceSelector
        devices={devices}
        selectedDeviceId={deviceId}
        onSelectDevice={jest.fn()}
        workspaces={[workspace]}
        selectedWorkspaceId={workspace.id}
        onSelectWorkspace={jest.fn()}
        flattenWorkspaces
        selectionPending={selectionPending}
      />
    );
    const { host, rerender, cleanup } = await renderSelector(selector('mike', false));
    const trigger = host.querySelector('button[aria-label="Select employee"]');
    expect(trigger?.getAttribute('aria-busy')).toBe('false');
    await rerender(selector('agle', true));
    expect(host.querySelector('button[aria-label="Select employee"]')).toBe(trigger);
    expect(trigger?.getAttribute('aria-busy')).toBe('true');
    expect(trigger?.textContent).toContain('Contacting Agle...');
    await rerender(selector('agle', false));
    expect(trigger?.getAttribute('aria-busy')).toBe('false');
    expect(trigger?.textContent).not.toContain('Contacting');
    await cleanup();
  });

  it('groups teams with their manager first and explicit role labels', async () => {
    const workspace = createWorkspace({
      id: 'teams',
      label: 'Teams',
      slug: 'teams',
      companyId: 'aglit.ai',
      companyName: 'Aglit',
    });
    const devices = [
      ['Agle', 'squad', 'Aglit Squad', 'IC'],
      ['Mike', 'squad', 'Aglit Squad', 'Manager'],
      ['Brian', 'demo', 'Demo Team', 'IC'],
      ['Milly', 'demo', 'Demo Team', 'Manager'],
    ].map(([name, id, teamName, role]) =>
      createManagedDevice({
        deviceId: name,
        deviceName: name,
        employeeTeam: { id, name: teamName, role: role as 'IC' | 'Manager' },
        attachedDevices:
          name === 'Agle'
            ? [
                { deviceId: 'iphone', displayName: 'iPhone', platform: 'ios' },
                { deviceId: 'android', displayName: 'Pixel XL', platform: 'android' },
              ]
            : undefined,
        managedWorkspaces: [{ workspaceId: workspace.id, slug: workspace.slug }],
      })
    );
    const { host, cleanup } = await renderEmployeeSelector({ devices, workspaces: [workspace] });
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]');
    expect(trigger?.textContent).toContain('Employee');
    expect(trigger?.textContent).not.toMatch(/\((Manager|IC)\)/);
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });
    expect(host.textContent).toContain('Aglit Squad');
    expect(host.textContent).toContain('Demo Team');
    expect(host.textContent).toContain('Mac · iPhone · Pixel XL');
    const names = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href]')).map(row =>
      row.querySelector<HTMLElement>('.font-semibold')?.textContent?.trim()
    );
    expect(names).toEqual(['Mike (Manager)', 'Agle (IC)', 'Milly (Manager)', 'Brian (IC)']);
    cleanup();
  });

  it('lists employees alphabetically by name', async () => {
    const workspace = createWorkspace({
      id: 'alphabetical-workspace',
      label: 'Alphabetical',
      slug: 'alphabetical',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });
    const zelda = createManagedDevice({
      deviceId: 'device-zelda',
      deviceName: 'Zelda',
      managedWorkspaces: [{ workspaceId: workspace.id, slug: workspace.slug }],
    });
    const agle = createManagedDevice({
      deviceId: 'device-agle',
      deviceName: 'Agle',
      managedWorkspaces: [{ workspaceId: workspace.id, slug: workspace.slug }],
    });
    const milly = createManagedDevice({
      deviceId: 'device-milly',
      deviceName: 'Milly',
      managedWorkspaces: [{ workspaceId: workspace.id, slug: workspace.slug }],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [zelda, agle, milly],
      workspaces: [workspace],
      selectedDeviceId: zelda.deviceId,
      selectedWorkspaceId: workspace.id,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    const employeeNames = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href]')).map(row =>
      row.querySelector<HTMLElement>('.font-semibold')?.textContent?.trim()
    );
    expect(employeeNames).toEqual(['Agle', 'Milly', 'Zelda']);

    await cleanup();
  });

  it('renders device latest-frame previews with the row workspace context', async () => {
    const workspace = createWorkspace({
      id: '5c380cb04542b8c3a1d56ae108cd7c7d',
      label: 'Aglit',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      primaryAssistantName: 'Agle',
    });
    const miki = createManagedDevice({
      deviceId: '9ebc83c5d85d7b0e',
      deviceName: 'Miki',
      lastDesktopFrameUrl:
        '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?agentId=root-agent',
      lastDesktopFrameUpdatedAt: '2026-06-23T19:36:00.000Z',
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [miki],
      workspaces: [workspace],
      selectedDeviceId: miki.deviceId,
      selectedWorkspaceId: workspace.id,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    const preview = host.querySelector<HTMLImageElement>(
      'img[src*="/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png"]'
    );
    expect(preview).not.toBeNull();

    const url = new URL(preview?.getAttribute('src') ?? '', 'http://localhost');
    expect(url.searchParams.get('agentId')).toBe('root-agent');
    expect(url.searchParams.get('deviceId')).toBe(miki.deviceId);
    expect(url.searchParams.get('workspaceId')).toBe(workspace.id);
    expect(url.searchParams.get('devicePreviewVersion')).toBe('2026-06-23T19:36:00.000Z');

    await cleanup();
  });

  it('uses the device icon without requesting an invented preview when no URL is provided', async () => {
    const workspace = createWorkspace({
      id: 'eb57420296775912feb0cb28e0d54daf',
      label: 'Thrshld AI',
      slug: 'thrshld-ai',
      companyId: 'thrshld.ai',
      companyName: 'Thrshld AI',
      primaryAssistantName: 'Iris',
    });
    const iris = createManagedDevice({
      deviceId: '7ff0961a4b103a28',
      deviceName: 'Iris',
      platform: 'win',
      lastDesktopFrameUrl: undefined,
      lastDesktopFrameUpdatedAt: undefined,
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'thrshld.ai',
          companyName: 'Thrshld AI',
        },
      ],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [iris],
      workspaces: [workspace],
      selectedDeviceId: iris.deviceId,
      selectedWorkspaceId: workspace.id,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    const preview = host.querySelector<HTMLImageElement>(
      'img[src*="/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png"]'
    );
    expect(preview).toBeNull();
    expect(host.textContent).toContain('Iris');

    await cleanup();
  });

  it('retries a failed latest-frame preview when the selector reopens', async () => {
    const workspace = createWorkspace({
      id: 'eb57420296775912feb0cb28e0d54daf',
      label: 'Thrshld AI',
      slug: 'thrshld-ai',
      companyId: 'thrshld.ai',
      companyName: 'Thrshld AI',
      primaryAssistantName: 'Iris',
    });
    const iris = createManagedDevice({
      deviceId: '7ff0961a4b103a28',
      deviceName: 'Iris',
      platform: 'win',
      lastDesktopFrameUrl:
        '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?agentId=root-agent',
      lastDesktopFrameUpdatedAt: undefined,
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'thrshld.ai',
          companyName: 'Thrshld AI',
        },
      ],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [iris],
      workspaces: [workspace],
      selectedDeviceId: iris.deviceId,
      selectedWorkspaceId: workspace.id,
    });
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]');

    await act(async () => {
      toggle?.click();
    });

    const findPreview = () =>
      host.querySelector<HTMLImageElement>(
        'img[src*="/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png"]'
      );
    const initialPreview = findPreview();
    expect(initialPreview).not.toBeNull();

    await act(async () => {
      initialPreview?.dispatchEvent(new Event('error'));
    });
    expect(findPreview()).toBeNull();

    await act(async () => {
      toggle?.click();
    });
    await act(async () => {
      toggle?.click();
    });

    const retriedPreview = findPreview();
    expect(retriedPreview).not.toBeNull();
    const url = new URL(retriedPreview?.getAttribute('src') ?? '', 'http://localhost/');
    expect(url.searchParams.get('deviceId')).toBe(iris.deviceId);
    expect(url.searchParams.get('workspaceId')).toBe(workspace.id);

    await cleanup();
  });

  it('shows the managed device employee without workspace assistant aliases', async () => {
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

    expect(host.textContent).toContain('Other');
    expect(host.textContent).toContain('Agle');
    const employeeRow = host.querySelector<HTMLAnchorElement>('a[href]');
    expect(employeeRow?.textContent).not.toContain('Yelly');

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

    expect(host.textContent).toContain('Other');
    const employeeRow = host.querySelector<HTMLAnchorElement>('a[href]');
    expect(employeeRow?.textContent).toContain('Milly');
    expect(employeeRow?.textContent).not.toContain('Sales Assistant');
    expect(employeeRow?.textContent).not.toContain('Support Assistant');
    expect(employeeRow?.getAttribute('href')).toBe(`/employees/${milly.deviceId}/chats`);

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

    expect(host.textContent).toContain('Other');
    const employeeRow = host.querySelector<HTMLAnchorElement>('a[href]');
    expect(employeeRow?.textContent).toContain('Milly');
    expect(employeeRow?.textContent).not.toContain('Recruiting Assistant');
    expect(employeeRow?.getAttribute('href')).toBe(`/employees/${milly.deviceId}/chats`);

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

    expect(host.textContent).toContain('Other');
    expect(host.textContent).toContain('Agle');
    expect(host.textContent).toContain('Iris');

    await cleanup();
  });

  it('uses per-device managed workspace descriptions when devices share a workspace id', async () => {
    const aglitWorkspace = createWorkspace({
      id: '5c380cb04542b8c3a1d56ae108cd7c7d',
      label: 'Aglit',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      primaryAssistantName: 'Agle',
      primaryAssistantShortDescription: 'Agle shared description',
    });
    const agle = createManagedDevice({
      deviceId: '6274c588cc041450',
      deviceName: 'Agle',
      managedWorkspaces: [
        {
          workspaceId: aglitWorkspace.id,
          slug: aglitWorkspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
          primaryAssistantName: 'Agle',
          primaryAssistantShortDescription: 'Principal engineer for Aglit AI',
        },
      ],
    });
    const iris = createManagedDevice({
      deviceId: '7ff0961a4b103a28',
      deviceName: 'Iris',
      managedWorkspaces: [
        {
          workspaceId: aglitWorkspace.id,
          slug: aglitWorkspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
          primaryAssistantName: 'Iris',
          primaryAssistantShortDescription: 'Customer research and product operations',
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
      workspaceDeviceDescriptions: {
        [aglitWorkspace.id]: 'Agle description from workspace id map',
      },
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(host.textContent).toContain('Principal engineer for Aglit AI');
    expect(host.textContent).toContain('Customer research and product operations');
    expect(host.textContent).not.toContain('Agle description from workspace id map');

    await cleanup();
  });

  it('keeps visible employee options stable while an open refresh temporarily shrinks data', async () => {
    const workspace = createWorkspace({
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
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
          primaryAssistantName: 'Agle',
        },
      ],
    });
    const iris = createManagedDevice({
      deviceId: '7ff0961a4b103a28',
      deviceName: 'Iris',
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
          primaryAssistantName: 'Iris',
        },
      ],
    });
    let hangNextRefresh = false;
    let resolveRefresh: (() => void) | null = null;
    const onRefreshDevices = jest.fn<() => Promise<void>>(() => {
      if (!hangNextRefresh) {
        return Promise.resolve();
      }
      return new Promise<void>(resolve => {
        resolveRefresh = resolve;
      });
    });
    const selector = (devices: RemoteHeaderDeviceOption[], workspaces: AglitWorkspace[]) => (
      <RemoteWorkspaceDeviceSelector
        devices={devices}
        selectedDeviceId={agle.deviceId}
        onRefreshDevices={onRefreshDevices}
        onSelectDevice={jest.fn()}
        workspaces={workspaces}
        selectedWorkspaceId={workspace.id}
        onSelectWorkspace={jest.fn()}
        flattenWorkspaces={true}
        deferOpenUntilOptionsReady={true}
      />
    );

    const { host, rerender, cleanup } = await renderSelector(selector([agle, iris], [workspace]));

    hangNextRefresh = true;
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(host.textContent).toContain('Agle');
    expect(host.textContent).toContain('Iris');

    await rerender(selector([agle], [workspace]));

    expect(host.textContent).toContain('Other');
    expect(host.textContent).toContain('Agle');
    expect(host.textContent).toContain('Iris');

    await act(async () => {
      resolveRefresh?.();
    });

    expect(host.textContent).toContain('Other');
    expect(host.textContent).toContain('Agle');
    expect(host.textContent).not.toContain('Iris');

    await cleanup();
  });

  it('refreshes employee options on opening without syncing workspaces on mount', async () => {
    const workspace = createWorkspace({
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
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    const iris = createManagedDevice({
      deviceId: '7ff0961a4b103a28',
      deviceName: 'Iris',
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    const onRefreshDevices = jest.fn<() => Promise<void>>(() => Promise.resolve());
    const onRefresh = jest.fn<() => Promise<void>>(() => Promise.resolve());

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [agle, iris],
      workspaces: [workspace],
      selectedWorkspaceId: workspace.id,
      onRefreshDevices,
      onRefresh,
    });

    expect(onRefreshDevices).toHaveBeenCalledTimes(0);
    expect(onRefresh).toHaveBeenCalledTimes(0);
    expect(host.textContent).not.toContain('Iris');

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(onRefreshDevices).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(
      host.querySelector('button[aria-label="Select employee"]')?.getAttribute('aria-expanded')
    ).toBe('true');
    expect(host.textContent).toContain('Other');
    expect(host.textContent).toContain('Iris');

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(
      host.querySelector('button[aria-label="Select employee"]')?.getAttribute('aria-expanded')
    ).toBe('false');
    expect(host.textContent).not.toContain('Iris');

    await cleanup();
  });

  it('applies a background employee list update while the menu is open', async () => {
    const workspace = createWorkspace({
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
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    const iris = createManagedDevice({
      deviceId: '7ff0961a4b103a28',
      deviceName: 'Iris',
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    const selector = (devices: RemoteHeaderDeviceOption[]) => (
      <RemoteWorkspaceDeviceSelector
        devices={devices}
        selectedDeviceId={agle.deviceId}
        onSelectDevice={jest.fn()}
        workspaces={[workspace]}
        selectedWorkspaceId={workspace.id}
        onSelectWorkspace={jest.fn()}
        flattenWorkspaces={true}
      />
    );

    const { host, rerender, cleanup } = await renderSelector(selector([agle]));

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(host.textContent).toContain('Other');
    expect(host.textContent).toContain('Agle');
    expect(host.textContent).not.toContain('Iris');

    await rerender(selector([agle, iris]));

    expect(
      host.querySelector('button[aria-label="Select employee"]')?.getAttribute('aria-expanded')
    ).toBe('true');
    expect(host.textContent).toContain('Iris');

    await cleanup();
  });

  it('opens immediately from cached employees while a refresh continues in the background', async () => {
    const workspace = createWorkspace({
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
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    const iris = createManagedDevice({
      deviceId: '7ff0961a4b103a28',
      deviceName: 'Iris',
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    let resolveRefresh: (() => void) | null = null;
    const onRefreshDevices = jest.fn<() => Promise<void>>(
      () =>
        new Promise<void>(resolve => {
          resolveRefresh = resolve;
        })
    );

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [agle, iris],
      workspaces: [workspace],
      selectedWorkspaceId: workspace.id,
      onRefreshDevices,
      deferOpenUntilOptionsReady: true,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    expect(
      host.querySelector('button[aria-label="Select employee"]')?.getAttribute('aria-expanded')
    ).toBe('true');
    expect(host.textContent).toContain('Iris');
    expect(resolveRefresh).toEqual(expect.any(Function));
    await act(async () => {
      resolveRefresh?.();
    });

    await cleanup();
  });

  it('does not expose actual mailbox addresses as employee email addresses', async () => {
    const workspace = createWorkspace({
      id: '5c380cb04542b8c3a1d56ae108cd7c7d',
      label: 'Aglit',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      primaryAssistantName: 'Agle',
      remoteAccessAllowedEmailPatterns: ['allen@aglit.ai'],
    });
    const agle = createManagedDevice({
      deviceId: '6274c588cc041450',
      deviceName: 'Agle',
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
          remoteAccessAllowedEmailPatterns: ['allen@aglit.ai'],
        },
      ],
      agentEmailBoxes: [
        {
          agentId: 'root-agent',
          actualEmail: 'allen@aglit.ai',
        },
      ],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [agle],
      workspaces: [workspace],
      selectedWorkspaceId: workspace.id,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    const optionLink = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href]')).find(link =>
      link.textContent?.includes('Agle')
    );
    expect(optionLink?.title).not.toContain('can email for a response');
    expect(optionLink?.title).not.toContain('allen@aglit.ai');
    expect(host.textContent).not.toContain('allen@aglit.ai');

    await cleanup();
  });
  it('selects flattened employee rows with one atomic device/workspace callback', async () => {
    const workspace = createWorkspace({
      id: '5c380cb04542b8c3a1d56ae108cd7c7d',
      label: 'Aglit',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      primaryAssistantName: 'Agle',
    });
    const firstDevice = createManagedDevice({
      deviceId: 'first-device',
      deviceName: 'Miki',
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    const secondDevice = createManagedDevice({
      deviceId: 'second-device',
      deviceName: 'Agle',
      managedWorkspaces: [
        {
          workspaceId: workspace.id,
          slug: workspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    const onSelectDevice = jest.fn<(deviceId: string) => void>();
    const onSelectWorkspace = jest.fn<(workspaceId: string) => void>();
    const onSelectDeviceWorkspace = jest.fn<(deviceId: string, workspaceId: string) => void>();

    const { host, cleanup } = await renderSelector(
      <RemoteWorkspaceDeviceSelector
        devices={[firstDevice, secondDevice]}
        selectedDeviceId={firstDevice.deviceId}
        onSelectDevice={onSelectDevice}
        workspaces={[workspace]}
        selectedWorkspaceId={workspace.id}
        onSelectWorkspace={onSelectWorkspace}
        onSelectDeviceWorkspace={onSelectDeviceWorkspace}
        flattenWorkspaces={true}
      />
    );

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    const secondEmployeeLink = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href]')).find(
      link => link.getAttribute('href')?.includes(`/employees/${secondDevice.deviceId}/`)
    );
    expect(secondEmployeeLink).toBeTruthy();
    expect(secondEmployeeLink?.getAttribute('href')).toBe(
      `/employees/${secondDevice.deviceId}/chats`
    );

    await act(async () => {
      secondEmployeeLink?.click();
    });

    expect(onSelectDeviceWorkspace).toHaveBeenCalledTimes(1);
    expect(onSelectDeviceWorkspace).toHaveBeenCalledWith(secondDevice.deviceId, workspace.id);
    expect(onSelectDevice).not.toHaveBeenCalled();
    expect(onSelectWorkspace).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Contacting Agle...');

    await cleanup();
  });

  it('renders one employee row per canonical device while preserving workspace choices', async () => {
    const aglitWorkspace = createWorkspace({
      id: '5c380cb04542b8c3a1d56ae108cd7c7d',
      label: 'Aglit AI',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      primaryAssistantName: 'Agle',
    });
    const meridianWorkspace = createWorkspace({
      id: '5f8c08585cbc4ba986391f82d2c78a07',
      label: 'Meridian AI',
      slug: 'meridian-ai-aglit',
      companyId: 'meridian.ai',
      companyName: 'Meridian AI',
      primaryAssistantName: 'Merdy',
    });
    const millyAglit = createManagedDevice({
      deviceId: '6ff440cb793a8849',
      deviceName: 'Milly',
      managedWorkspaces: [
        {
          workspaceId: aglitWorkspace.id,
          slug: aglitWorkspace.slug,
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        },
      ],
    });
    const millyMeridian = createManagedDevice({
      deviceId: '6ff440cb793a8849',
      deviceName: 'Milly',
      managedWorkspaces: [
        {
          workspaceId: meridianWorkspace.id,
          slug: meridianWorkspace.slug,
          companyId: 'meridian.ai',
          companyName: 'Meridian AI',
        },
      ],
    });
    const onSelectDeviceWorkspace = jest.fn<(deviceId: string, workspaceId: string) => void>();
    const { host, cleanup } = await renderEmployeeSelector({
      devices: [millyAglit, millyMeridian],
      workspaces: [aglitWorkspace, meridianWorkspace],
      selectedDeviceId: millyAglit.deviceId,
      selectedWorkspaceId: aglitWorkspace.id,
      onSelectDeviceWorkspace,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    const millyRows = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href]')).filter(link =>
      link.textContent?.includes('Milly')
    );
    expect(millyRows).toHaveLength(1);
    expect(millyRows[0]?.textContent).not.toContain('Agle');
    expect(millyRows[0]?.textContent).not.toContain('Merdy');
    expect(millyRows[0]?.textContent).not.toContain('Aglit AI');
    expect(millyRows[0]?.textContent).not.toContain('Meridian AI');
    expect(host.querySelector('[aria-label="Milly workspaces"]')).toBeTruthy();

    await act(async () => {
      Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
        .find(button => button.textContent === 'Meridian AI')
        ?.click();
    });
    expect(onSelectDeviceWorkspace).toHaveBeenCalledWith(millyAglit.deviceId, meridianWorkspace.id);

    await cleanup();
  });

  it('does not merge distinct canonical devices that share a display name', async () => {
    const workspace = createWorkspace({
      id: 'same-name-workspace',
      label: 'Aglit AI',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });
    const devices = [
      createManagedDevice({ deviceId: 'milly-device-a', deviceName: 'Milly' }),
      createManagedDevice({ deviceId: 'milly-device-b', deviceName: 'Milly' }),
    ];
    const { host, cleanup } = await renderEmployeeSelector({
      devices,
      workspaces: [workspace],
      selectedDeviceId: devices[0].deviceId,
      selectedWorkspaceId: workspace.id,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Select employee"]')?.click();
    });

    const millyRows = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href]')).filter(link =>
      link.textContent?.includes('Milly')
    );
    expect(millyRows).toHaveLength(2);
    expect(millyRows.map(link => link.getAttribute('href'))).toEqual(
      expect.arrayContaining([
        expect.stringContaining('/employees/milly-device-a/'),
        expect.stringContaining('/employees/milly-device-b/'),
      ])
    );

    await cleanup();
  });
});
