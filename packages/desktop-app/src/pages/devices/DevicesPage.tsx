import { useCallback, useEffect, useMemo, useState } from 'react';

import { AppWindow, Home, Monitor, PlayCircle } from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import { DetailView, SearchList, SearchListLayout } from '../../components/layouts';
import type { BaseListItem, FilterPill, TabConfig } from '../../components/layouts';
import { executeTool } from '../../hooks/useToolsAPI';
import { usePageStore } from '../../stores/pageStore';
import {
  SmartHomeDeviceSummary,
  SmartHomeListCard,
} from './components/SmartHomeListCard';

type TvApp = {
  id: string;
  name: string;
};

type TvDevice = {
  id: string;
  platform?: 'androidtv' | 'roku';
  status: string;
  adbEnabled?: boolean;
  name?: string;
  ip?: string;
  port?: number;
  model?: string;
  product?: string;
  device?: string;
  appsInstalled?: string[];
  appsDetailed?: TvApp[];
};

type SmartHomeDevice = SmartHomeDeviceSummary & {
  recommended?: Array<{
    domain: string;
    service: string;
    fields: string[];
  }>;
};

type DevicesListItem = BaseListItem & {
  kind: 'tv' | 'smart-home';
  tvDevice?: TvDevice;
  smartHomeDevice?: SmartHomeDevice;
};

const CRUNCHYROLL_ANDROID_PACKAGE = 'com.crunchyroll.crunchyroid';
const CRUNCHYROLL_ROKU_APP_ID = '2595';
const CRUNCHYROLL_TOOL_ID = 'custom_crunchyroll';

const formatDeviceName = (device: TvDevice): string => {
  return device.name || device.model || device.product || device.device || device.id;
};

const formatDeviceSubtitle = (device: TvDevice): string => {
  const platform = device.platform === 'roku' ? 'Roku' : 'Android TV';
  const connection = device.ip ? `${device.ip}${device.port ? `:${device.port}` : ''}` : device.id;
  return `${platform} · ${connection}`;
};

const getDeviceApps = (device: TvDevice): TvApp[] => {
  if (Array.isArray(device.appsDetailed) && device.appsDetailed.length > 0) {
    return device.appsDetailed;
  }
  if (Array.isArray(device.appsInstalled)) {
    return device.appsInstalled.map(id => ({ id, name: id }));
  }
  return [];
};

const resolveCrunchyrollTool = (app: TvApp, device: TvDevice): string | null => {
  if (device.platform === 'androidtv' && app.id === CRUNCHYROLL_ANDROID_PACKAGE) {
    return CRUNCHYROLL_TOOL_ID;
  }
  if (device.platform === 'roku' && app.id === CRUNCHYROLL_ROKU_APP_ID) {
    return CRUNCHYROLL_TOOL_ID;
  }
  return null;
};

const DeviceDetailsPanel = ({ item }: { item: DevicesListItem }) => {
  const device = item.tvDevice;
  if (!device) return null;
  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title="Setup checklist"
        description="Enable control for this device before automations run."
      >
        {device.platform === 'roku' ? (
          <ul className="space-y-1 text-sm text-slate-300">
            <li>Settings → System → Advanced system settings</li>
            <li>Control by mobile apps → Permissive</li>
            <li>Keep the Roku and desktop on the same network</li>
          </ul>
        ) : (
          <ul className="space-y-1 text-sm text-slate-300">
            <li>Settings → Device Preferences → About → tap Build 7x</li>
            <li>Developer options → Wireless debugging → Pair device</li>
            <li>Use the pairing code with action=pair, then action=connect</li>
          </ul>
        )}
      </DetailSectionCard>

      <DetailSectionCard title="Device status" description="Current device details.">
        <div className="grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Name</p>
            <p className="mt-1 text-slate-100">{formatDeviceName(device)}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Status</p>
            <p className="mt-1 text-slate-100">{device.status}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Platform</p>
            <p className="mt-1 text-slate-100">{device.platform ?? 'unknown'}</p>
          </div>
          {device.platform === 'androidtv' && (
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">ADB</p>
              <p className="mt-1 text-slate-100">{device.adbEnabled ? 'Enabled' : 'Disabled'}</p>
            </div>
          )}
        </div>
      </DetailSectionCard>
    </div>
  );
};

const DeviceAppsPanel = ({ item }: { item: DevicesListItem }) => {
  const device = item.tvDevice;
  if (!device) return null;
  const apps = useMemo(() => getDeviceApps(device), [device]);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const setToolPageToolId = usePageStore(state => state.setToolPageToolId);

  const handleOpenApp = useCallback(
    async (appId: string) => {
      await executeTool({
        toolName: 'p1_tv',
        args: {
          action: 'launch_app',
          deviceId: device.id,
          packageName: appId,
        },
        x_aglit_tool_reason: 'UI: Launch TV app',
      });
    },
    [device.id]
  );

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title="Installed apps"
        description="Apps discovered on this device."
      >
        {apps.length === 0 ? (
          <div className="text-sm text-slate-400">
            No apps listed yet. Ensure device discovery includes app enumeration.
          </div>
        ) : (
          <div className="grid gap-3">
            {apps.map(app => {
              const toolId = resolveCrunchyrollTool(app, device);
              return (
                <div
                  key={app.id}
                  className="flex flex-col gap-2 rounded-2xl border border-slate-800/60 bg-slate-950/50 px-4 py-3 text-sm text-slate-200 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-medium text-slate-100">{app.name}</p>
                    <p className="text-xs text-slate-500">{app.id}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleOpenApp(app.id)}
                      className="inline-flex items-center gap-2 rounded-full border border-slate-700/60 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-slate-500/80 hover:text-white"
                    >
                      <PlayCircle className="h-3.5 w-3.5" />
                      Open
                    </button>
                    {toolId && (
                      <button
                        type="button"
                        onClick={() => {
                          setToolPageToolId(toolId);
                          setCurrentView('tools-custom');
                        }}
                        className="inline-flex items-center gap-2 rounded-full border border-slate-700/60 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-slate-500/80 hover:text-white"
                      >
                        <AppWindow className="h-3.5 w-3.5" />
                        Tools
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </DetailSectionCard>
    </div>
  );
};

const SmartHomeDeviceDetailsPanel = ({
  item,
}: {
  item: DevicesListItem;
}) => {
  const device = item.smartHomeDevice;
  if (!device) return null;

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard title="Device summary" description="Home Assistant device details.">
        <div className="grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Name</p>
            <p className="mt-1 text-slate-100">{device.name}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Manufacturer</p>
            <p className="mt-1 text-slate-100">{device.manufacturer ?? '—'}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Model</p>
            <p className="mt-1 text-slate-100">{device.model ?? '—'}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Entities</p>
            <p className="mt-1 text-slate-100">{device.entities.length}</p>
          </div>
        </div>
      </DetailSectionCard>

      <DetailSectionCard title="Entities" description="States reported by Home Assistant.">
        {device.entities.length === 0 ? (
          <div className="text-sm text-slate-400">No entities available.</div>
        ) : (
          <div className="grid gap-2">
            {device.entities.map(entity => (
              <div
                key={entity.entity_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/70 bg-slate-950/60 px-3 py-2 text-sm"
              >
                <span className="text-slate-100">{entity.entity_id}</span>
                <span className="text-xs text-slate-400">{entity.state}</span>
              </div>
            ))}
          </div>
        )}
      </DetailSectionCard>

      <DetailSectionCard
        title="Recommended services"
        description="Suggested actions for this device."
      >
        {device.recommended && device.recommended.length > 0 ? (
          <div className="flex flex-wrap gap-2 text-xs text-slate-300">
            {device.recommended.map(service => (
              <span
                key={`${service.domain}.${service.service}`}
                className="rounded-full border border-slate-700/60 px-2 py-1"
              >
                {service.domain}.{service.service}
              </span>
            ))}
          </div>
        ) : (
          <div className="text-sm text-slate-400">No recommended services yet.</div>
        )}
      </DetailSectionCard>
    </div>
  );
};

export function DevicesPage() {
  const [devices, setDevices] = useState<TvDevice[]>([]);
  const [smartHomeDevices, setSmartHomeDevices] = useState<SmartHomeDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingSmartHome, setLoadingSmartHome] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [smartHomeError, setSmartHomeError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'tvs' | 'smart-home'>('tvs');
  const [enableDialogOpen, setEnableDialogOpen] = useState(false);
  const [providerSearch, setProviderSearch] = useState('');
  const [selectedProviderId, setSelectedProviderId] = useState('home-assistant');
  const [capabilityDialog, setCapabilityDialog] = useState<{
    deviceName: string;
    label: string;
    entries: Array<{ entityId: string; value: unknown }>;
  } | null>(null);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const result = await executeTool({
        toolName: 'p1_tv',
        args: {
          action: 'list_tvs',
          includeOffline: true,
          includePackages: true,
        },
        x_aglit_tool_reason: 'UI: List TV devices',
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Unable to load TV devices.');
      }

      const payload = result.data as { tvs?: TvDevice[] };
      setDevices(Array.isArray(payload.tvs) ? payload.tvs : []);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSmartHomeDevices = useCallback(async () => {
    setLoadingSmartHome(true);
    setSmartHomeError(null);

    try {
      const devicesCollected: SmartHomeDevice[] = [];
      let cursor: string | undefined = undefined;
      let pages = 0;

      while (pages < 5) {
        const result = await executeTool({
          toolName: 'p1_smart_home',
          args: {
            action: 'list_devices',
            limit: 100,
            cursor,
          },
          x_aglit_tool_reason: 'UI: List smart home devices',
        });

        if (!result.success || !result.data) {
          throw new Error(result.error || 'Unable to load smart home devices.');
        }

        const payload = result.data as {
          devices?: SmartHomeDevice[];
          nextCursor?: string;
        };

        if (Array.isArray(payload.devices)) {
          devicesCollected.push(...payload.devices);
        }

        cursor = payload.nextCursor;
        pages += 1;

        if (!cursor) {
          break;
        }
      }

      setSmartHomeDevices(devicesCollected);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSmartHomeError(message);
    } finally {
      setLoadingSmartHome(false);
    }
  }, []);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  useEffect(() => {
    if (activeCategory === 'smart-home' && smartHomeDevices.length === 0) {
      void loadSmartHomeDevices();
    }
  }, [activeCategory, loadSmartHomeDevices, smartHomeDevices.length]);

  useEffect(() => {
    setSelectedId(null);
  }, [activeCategory]);

  const tvItems = useMemo(() => {
    const now = new Date().toISOString();
    return devices.map(device => ({
      id: device.id,
      name: formatDeviceName(device),
      description: formatDeviceSubtitle(device),
      icon: <Monitor className="h-4 w-4" />,
      createdAt: now,
      kind: 'tv' as const,
      tvDevice: device,
    }));
  }, [devices]);

  const smartHomeItems = useMemo(() => {
    const now = new Date().toISOString();
    return smartHomeDevices.map(device => ({
      id: device.device_id,
      name: device.name,
      description: [device.manufacturer, device.model].filter(Boolean).join(' · '),
      icon: <Home className="h-4 w-4" />,
      createdAt: now,
      kind: 'smart-home' as const,
      smartHomeDevice: device,
    }));
  }, [smartHomeDevices]);

  const deviceItems = activeCategory === 'tvs' ? tvItems : smartHomeItems;

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return deviceItems;
    return deviceItems.filter(item =>
      [
        item.name,
        item.description,
        item.kind === 'tv' ? item.tvDevice?.id : item.smartHomeDevice?.device_id,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(query)
    );
  }, [deviceItems, searchQuery]);

  const selectedItem = useMemo(
    () => deviceItems.find(item => item.id === selectedId) ?? null,
    [deviceItems, selectedId]
  );

  const detailTabs = useMemo<TabConfig[]>(() => {
    if (!selectedItem) return [];
    if (selectedItem.kind === 'smart-home') {
      return [
        {
          id: 'details',
          label: 'Details',
          component: SmartHomeDeviceDetailsPanel,
        },
      ];
    }
    return [
      {
        id: 'details',
        label: 'Details',
        component: DeviceDetailsPanel,
      },
      {
        id: 'apps',
        label: 'Apps',
        component: DeviceAppsPanel,
      },
    ];
  }, [selectedItem]);

  const filters = useMemo<FilterPill[]>(
    () => [
      { id: 'tvs', label: 'TVs', count: tvItems.length },
      { id: 'smart-home', label: 'Smart Home', count: smartHomeItems.length },
    ],
    [smartHomeItems.length, tvItems.length]
  );

  const providers = useMemo(
    () => [
      {
        id: 'home-assistant',
        name: 'Home Assistant',
        summary: 'Built-in local Home Assistant Core with full device support.',
        steps: [
          'Open Home Assistant and create an admin account',
          'Add integrations for your devices (e.g., Govee)',
          'Create a long-lived access token',
          'Store the token in Smart Home tool settings',
        ],
      },
      {
        id: 'govee',
        name: 'Govee',
        summary: 'Connect via Home Assistant Govee integration.',
        steps: [
          'In Home Assistant, add the Govee integration',
          'Sign in to your Govee account and authorize',
          'Confirm devices appear in Home Assistant',
        ],
      },
      {
        id: 'philips-hue',
        name: 'Philips Hue',
        summary: 'Connect via Home Assistant Hue integration.',
        steps: [
          'Add the Hue integration in Home Assistant',
          'Press the bridge pairing button when prompted',
          'Confirm lights appear in the device list',
        ],
      },
    ],
    []
  );

  const filteredProviders = useMemo(() => {
    const query = providerSearch.trim().toLowerCase();
    if (!query) {
      return providers;
    }
    return providers.filter(provider =>
      [provider.name, provider.summary].join(' ').toLowerCase().includes(query)
    );
  }, [providerSearch, providers]);

  const selectedProvider = useMemo(
    () => providers.find(provider => provider.id === selectedProviderId) ?? providers[0],
    [providers, selectedProviderId]
  );

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedId} onBack={() => setSelectedId(null)}>
        <SearchList<DevicesListItem>
          items={filteredItems}
          selectedId={selectedId ?? undefined}
          onSelect={setSelectedId}
          loading={activeCategory === 'tvs' ? loading : loadingSmartHome}
          error={activeCategory === 'tvs' ? error : smartHomeError}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search devices"
          pageTitle="Devices"
          pageDescription={
            activeCategory === 'tvs'
              ? 'Connected TVs available to automation tools.'
              : 'Home Assistant devices available to automation tools.'
          }
          filters={filters}
          activeFilter={activeCategory}
          onFilterChange={filterId => setActiveCategory(filterId as 'tvs' | 'smart-home')}
          headerPrimaryActions={
            activeCategory === 'smart-home' ? (
              <button
                type="button"
                onClick={() => setEnableDialogOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-emerald-400/30 bg-emerald-500/20 px-4 py-2 text-sm font-semibold text-emerald-100 transition hover:border-emerald-400/50 hover:bg-emerald-500/30 focus:outline-none focus:ring-2 focus:ring-emerald-400/50"
              >
                Enable
              </button>
            ) : undefined
          }
          renderItem={
            activeCategory === 'smart-home'
              ? (item, isSelected, onClick) =>
                  item.smartHomeDevice ? (
                    <SmartHomeListCard
                      device={item.smartHomeDevice}
                      isSelected={isSelected}
                      onSelect={onClick}
                      onCapabilityClick={payload =>
                        setCapabilityDialog({
                          deviceName: item.smartHomeDevice?.name ?? 'Device',
                          label: payload.label,
                          entries: payload.entries,
                        })
                      }
                    />
                  ) : null
              : undefined
          }
          emptyStateTitle="No devices"
          emptyStateDescription={
            activeCategory === 'tvs'
              ? 'Connect a TV to see it here.'
              : 'Enable Home Assistant to see devices here.'
          }
          noResultsTitle="No matching devices"
          noResultsDescription="Try another search term."
        />

        <DetailView<DevicesListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={[]}
          title={selectedItem?.name}
          subtitle={
            selectedItem?.kind === 'tv' && selectedItem.tvDevice
              ? formatDeviceSubtitle(selectedItem.tvDevice)
              : selectedItem?.description
          }
          emptyStateTitle="Select a TV"
          emptyStateDescription={
            activeCategory === 'tvs'
              ? 'Choose a device to view details and apps.'
              : 'Choose a device to view details.'
          }
          onBack={() => setSelectedId(null)}
        />
      </SearchListLayout>

      <Dialog
        isOpen={enableDialogOpen}
        onClose={() => setEnableDialogOpen(false)}
        title="Enable smart home providers"
        description="Search providers and follow their integration steps."
        showHeaderIcon={false}
        maxWidth="4xl"
      >
        <div className="flex flex-col gap-4">
          <input
            type="text"
            value={providerSearch}
            onChange={event => setProviderSearch(event.target.value)}
            placeholder="Search providers (e.g., Govee)"
            className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-4 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400/60 focus:outline-none"
          />

          <div className="grid gap-4 md:grid-cols-[240px_1fr]">
            <div className="flex max-h-[360px] flex-col gap-2 overflow-y-auto pr-1">
              {filteredProviders.map(provider => (
                <button
                  key={provider.id}
                  type="button"
                  onClick={() => setSelectedProviderId(provider.id)}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                    provider.id === selectedProvider?.id
                      ? 'border-emerald-400/50 bg-emerald-500/10 text-emerald-100'
                      : 'border-slate-800/70 bg-slate-950/70 text-slate-300 hover:border-slate-600/70'
                  }`}
                >
                  <p className="text-sm font-semibold text-slate-100">{provider.name}</p>
                  <p className="text-[11px] text-slate-400">{provider.summary}</p>
                </button>
              ))}
              {filteredProviders.length === 0 && (
                <div className="rounded-xl border border-slate-800/70 bg-slate-950/70 px-3 py-2 text-xs text-slate-400">
                  No providers match that search.
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-800/60 bg-slate-950/60 p-4 text-sm text-slate-200">
              <p className="text-base font-semibold text-slate-100">
                {selectedProvider?.name ?? 'Select a provider'}
              </p>
              <p className="mt-1 text-xs text-slate-400">{selectedProvider?.summary}</p>
              {selectedProvider?.steps && (
                <ul className="mt-3 space-y-1 text-xs text-slate-300">
                  {selectedProvider.steps.map(step => (
                    <li key={step}>{step}</li>
                  ))}
                </ul>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEnableDialogOpen(false);
                    setActiveCategory('smart-home');
                    void loadSmartHomeDevices();
                  }}
                  className="inline-flex items-center justify-center rounded-xl border border-emerald-400/40 px-3 py-2 text-xs font-semibold text-emerald-100 transition hover:border-emerald-300/70 hover:text-emerald-50"
                >
                  Finish setup
                </button>
              </div>
            </div>
          </div>
        </div>
      </Dialog>

      <Dialog
        isOpen={Boolean(capabilityDialog)}
        onClose={() => setCapabilityDialog(null)}
        title={
          capabilityDialog
            ? `${capabilityDialog.deviceName} · ${capabilityDialog.label}`
            : undefined
        }
        showHeaderIcon={false}
        maxWidth="lg"
      >
        {capabilityDialog ? (
          <div className="space-y-3 text-sm text-slate-200">
            {capabilityDialog.entries.map(entry => (
              <div
                key={entry.entityId}
                className="rounded-xl border border-slate-800/70 bg-slate-950/60 px-3 py-2"
              >
                <p className="text-xs text-slate-400">{entry.entityId}</p>
                <p className="text-sm text-slate-100 break-words">
                  {Array.isArray(entry.value)
                    ? entry.value.join(', ')
                    : typeof entry.value === 'boolean'
                      ? entry.value
                        ? 'supported'
                        : 'not supported'
                      : entry.value === null || entry.value === undefined
                        ? '—'
                        : String(entry.value)}
                </p>
              </div>
            ))}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
