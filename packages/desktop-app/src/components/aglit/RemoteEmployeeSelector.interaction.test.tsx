import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { RemoteEmployeeSelector } from './RemoteEmployeeSelector';
import {
  createManagedDevice,
  createWorkspace,
  renderEmployeeSelector,
  renderSelector,
} from './RemoteEmployeeSelector.test-support';

jest.mock('@/config/api', () => ({
  buildRemoteAccessViewPath: jest.fn(
    (deviceId: string, options?: { page?: string }) =>
      `/employees/${deviceId}/${options?.page === 'tasks' ? 'tasks' : 'chats'}`
  ),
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

describe('RemoteEmployeeSelector selection and previews', () => {
  it('keeps connection progress visible after the selected route updates until runtime is ready', async () => {
    const workspace = createWorkspace({ id: 'squad', label: 'Squad' });
    const devices = [
      createManagedDevice({ deviceId: 'mike', deviceName: 'Mike' }),
      createManagedDevice({ deviceId: 'agle', deviceName: 'Agle' }),
    ];
    const selector = (deviceId: string, selectionPending: boolean) => (
      <RemoteEmployeeSelector
        devices={devices}
        selectedDeviceId={deviceId}
        onSelectDevice={jest.fn()}
        workspaces={[workspace]}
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
        managedWorkspaces: [{ slug: workspace.slug }],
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
      managedWorkspaces: [{ slug: workspace.slug }],
    });
    const agle = createManagedDevice({
      deviceId: 'device-agle',
      deviceName: 'Agle',
      managedWorkspaces: [{ slug: workspace.slug }],
    });
    const milly = createManagedDevice({
      deviceId: 'device-milly',
      deviceName: 'Milly',
      managedWorkspaces: [{ slug: workspace.slug }],
    });

    const { host, cleanup } = await renderEmployeeSelector({
      devices: [zelda, agle, milly],
      workspaces: [workspace],
      selectedDeviceId: zelda.deviceId,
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

    await cleanup();
  });
});
