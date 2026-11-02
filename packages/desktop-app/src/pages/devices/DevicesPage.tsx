import { useCallback, useEffect, useMemo, useState } from 'react';

import { Home, Monitor, Printer, RefreshCw } from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { DetailView, SearchList, SearchListLayout } from '../../components/layouts';
import type { BaseListItem, TabConfig } from '../../components/layouts';
import { executeTool } from '../../hooks/useToolsAPI';
import { usePageStore } from '../../stores/pageStore';
import type { PrinterDevice } from '../../stores/printerStore';
import { usePrinterStore } from '../../stores/printerStore';
import type { TvDevice } from '../../stores/tvStore';
import { useTvStore } from '../../stores/tvStore';

type SmartHomeEntitySummary = {
  entity_id: string;
  state: string;
};

type SmartHomeDeviceSummary = {
  device_id: string;
  name: string;
  manufacturer?: string;
  model?: string;
  entities: SmartHomeEntitySummary[];
};

type UnifiedDeviceType = 'tv' | 'printer' | 'smart_home';

type UnifiedDevicesListItem = BaseListItem & {
  deviceType: UnifiedDeviceType;
  tvDevice?: TvDevice;
  printerDevice?: PrinterDevice;
  smartHomeDevice?: SmartHomeDeviceSummary;
};

const formatTvName = (device: TvDevice): string => {
  return device.name || device.model || device.product || device.device || device.id;
};

const formatTvDescription = (device: TvDevice): string => {
  const platform = device.platform === 'roku' ? 'Roku TV' : 'Android TV';
  const connection = device.ip ? `${device.ip}${device.port ? `:${device.port}` : ''}` : device.id;
  return `${platform} · ${connection}`;
};

const formatPrinterName = (printer: PrinterDevice): string => {
  return printer.name || printer.id || 'Unknown printer';
};

const formatPrinterDescription = (printer: PrinterDevice): string => {
  const status = printer.status || (printer.online === false ? 'Offline' : 'Unknown status');
  const location = printer.location ? ` · ${printer.location}` : '';
  return `Printer · ${status}${location}`;
};

const formatSmartHomeDescription = (device: SmartHomeDeviceSummary): string => {
  const summary = [device.manufacturer, device.model].filter(Boolean).join(' · ');
  if (summary) {
    return `Smart Home · ${summary}`;
  }
  return `Smart Home · ${device.entities.length} entities`;
};

const formatDeviceTypeLabel = (item: UnifiedDevicesListItem): string => {
  switch (item.deviceType) {
    case 'tv':
      return 'TV';
    case 'printer':
      return 'Printer';
    case 'smart_home':
      return 'Smart Home';
    default:
      return 'Device';
  }
};

const formatDetailSubtitle = (item: UnifiedDevicesListItem): string => {
  switch (item.deviceType) {
    case 'tv':
      return item.tvDevice ? formatTvDescription(item.tvDevice) : 'TV device';
    case 'printer':
      return item.printerDevice ? formatPrinterDescription(item.printerDevice) : 'Printer device';
    case 'smart_home':
      return item.smartHomeDevice ? formatSmartHomeDescription(item.smartHomeDevice) : 'Smart home';
    default:
      return 'Device';
  }
};

const DeviceDetailsPanel = ({ item }: { item: UnifiedDevicesListItem }) => {
  const setCurrentView = usePageStore(state => state.setCurrentView);

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard title="Device Summary" description="Core details for the selected device.">
        <div className="grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Type</p>
            <p className="mt-1 text-slate-100">{formatDeviceTypeLabel(item)}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Name</p>
            <p className="mt-1 text-slate-100">{item.name}</p>
          </div>
          <div className="sm:col-span-2">
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Connection</p>
            <p className="mt-1 text-slate-100">{formatDetailSubtitle(item)}</p>
          </div>
        </div>
      </DetailSectionCard>

      {item.deviceType === 'tv' && item.tvDevice && (
        <DetailSectionCard title="TV Status" description="Platform and pairing state.">
          <div className="grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Platform</p>
              <p className="mt-1 text-slate-100">{item.tvDevice.platform || 'Unknown'}</p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Status</p>
              <p className="mt-1 text-slate-100">{item.tvDevice.status}</p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Remote Paired</p>
              <p className="mt-1 text-slate-100">{item.tvDevice.remotePaired ? 'Yes' : 'No'}</p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">ADB Enabled</p>
              <p className="mt-1 text-slate-100">{item.tvDevice.adbEnabled ? 'Yes' : 'No'}</p>
            </div>
          </div>
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setCurrentView('devices-tv')}
              className="inline-flex items-center rounded-full border border-slate-700/60 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-slate-500/80 hover:text-white"
            >
              Open TV Controls
            </button>
          </div>
        </DetailSectionCard>
      )}

      {item.deviceType === 'printer' && item.printerDevice && (
        <DetailSectionCard title="Printer Status" description="Queue and connectivity details.">
          <div className="grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Status</p>
              <p className="mt-1 text-slate-100">
                {item.printerDevice.status ||
                  (item.printerDevice.online === false ? 'Offline' : 'Unknown')}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Default</p>
              <p className="mt-1 text-slate-100">{item.printerDevice.isDefault ? 'Yes' : 'No'}</p>
            </div>
            {item.printerDevice.driver && (
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Driver</p>
                <p className="mt-1 text-slate-100">{item.printerDevice.driver}</p>
              </div>
            )}
            {item.printerDevice.uri && (
              <div className="sm:col-span-2">
                <p className="text-xs uppercase tracking-[0.2em] text-slate-500">URI</p>
                <p className="mt-1 break-all text-slate-100">{item.printerDevice.uri}</p>
              </div>
            )}
          </div>
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setCurrentView('devices-printers')}
              className="inline-flex items-center rounded-full border border-slate-700/60 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-slate-500/80 hover:text-white"
            >
              Open Printer Controls
            </button>
          </div>
        </DetailSectionCard>
      )}

      {item.deviceType === 'smart_home' && item.smartHomeDevice && (
        <DetailSectionCard
          title="Smart Home Entities"
          description="Entity IDs reported by Home Assistant."
        >
          {item.smartHomeDevice.entities.length === 0 ? (
            <div className="text-sm text-slate-400">No entities reported.</div>
          ) : (
            <div className="grid gap-2">
              {item.smartHomeDevice.entities.slice(0, 40).map(entity => (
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
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setCurrentView('devices-smart-home')}
              className="inline-flex items-center rounded-full border border-slate-700/60 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-slate-500/80 hover:text-white"
            >
              Open Smart Home Controls
            </button>
          </div>
        </DetailSectionCard>
      )}
    </div>
  );
};

export function DevicesPage() {
  const tvDevices = useTvStore(state => state.devices);
  const tvLoading = useTvStore(state => state.loading);
  const tvError = useTvStore(state => state.error);
  const loadTvs = useTvStore(state => state.loadTvs);

  const printers = usePrinterStore(state => state.printers);
  const printerLoading = usePrinterStore(state => state.loading);
  const printerError = usePrinterStore(state => state.error);
  const loadPrinters = usePrinterStore(state => state.loadPrinters);

  const [smartHomeDevices, setSmartHomeDevices] = useState<SmartHomeDeviceSummary[]>([]);
  const [smartHomeLoading, setSmartHomeLoading] = useState(false);
  const [smartHomeError, setSmartHomeError] = useState<string | null>(null);
  const [smartHomeInstalling, setSmartHomeInstalling] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const loadSmartHomeDevices = useCallback(async () => {
    setSmartHomeLoading(true);
    if (!smartHomeInstalling) {
      setSmartHomeError(null);
    }

    try {
      const collected: SmartHomeDeviceSummary[] = [];
      let cursor: string | undefined;
      let pages = 0;

      while (pages < 5) {
        const result = await executeTool({
          toolName: 'p1_device',
          args: {
            device: 'smart_home',
            action: 'list_devices',
            args: {
              limit: 100,
              cursor,
            },
          },
          x_aglit_ai_tool_reason: 'UI: List smart home devices for unified devices page',
        });

        if (!result.success || !result.data) {
          throw new Error(result.error || 'Unable to load smart home devices.');
        }

        const payload = result.data as {
          devices?: SmartHomeDeviceSummary[];
          nextCursor?: string;
        };

        if (Array.isArray(payload.devices)) {
          collected.push(...payload.devices);
        }

        cursor = payload.nextCursor;
        pages += 1;

        if (!cursor) {
          break;
        }
      }

      setSmartHomeDevices(collected);
      setSmartHomeInstalling(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const installInProgress =
        message.toLowerCase().includes('dev bootstrap is currently running') ||
        message.toLowerCase().includes('bootstrapping local dev environment');
      if (installInProgress) {
        setSmartHomeInstalling(true);
        setSmartHomeError(null);
      } else {
        setSmartHomeInstalling(false);
        setSmartHomeError(message);
      }
    } finally {
      setSmartHomeLoading(false);
    }
  }, [smartHomeInstalling]);

  const refreshAllDevices = useCallback(async () => {
    await Promise.all([
      loadTvs({ includePackages: false, includeMdns: true, mdnsTimeoutMs: 600 }),
      loadPrinters({ includeOffline: true }),
      loadSmartHomeDevices(),
    ]);
  }, [loadPrinters, loadSmartHomeDevices, loadTvs]);

  useEffect(() => {
    void refreshAllDevices();
  }, [refreshAllDevices]);

  useEffect(() => {
    if (!smartHomeInstalling) {
      return;
    }
    const timer = window.setTimeout(() => {
      void loadSmartHomeDevices();
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [loadSmartHomeDevices, smartHomeInstalling]);

  const allItems = useMemo<UnifiedDevicesListItem[]>(() => {
    const now = new Date().toISOString();

    const tvItems: UnifiedDevicesListItem[] = tvDevices.map(tvDevice => ({
      id: `tv:${tvDevice.id}`,
      name: formatTvName(tvDevice),
      description: formatTvDescription(tvDevice),
      createdAt: now,
      icon: <Monitor className="h-4 w-4" />,
      deviceType: 'tv',
      tvDevice,
    }));

    const printerItems: UnifiedDevicesListItem[] = printers.map(printerDevice => ({
      id: `printer:${printerDevice.id}`,
      name: formatPrinterName(printerDevice),
      description: formatPrinterDescription(printerDevice),
      createdAt: now,
      icon: <Printer className="h-4 w-4" />,
      deviceType: 'printer',
      printerDevice,
    }));

    const smartHomeItems: UnifiedDevicesListItem[] = smartHomeDevices.map(device => ({
      id: `smart-home:${device.device_id}`,
      name: device.name || device.device_id,
      description: formatSmartHomeDescription(device),
      createdAt: now,
      icon: <Home className="h-4 w-4" />,
      deviceType: 'smart_home',
      smartHomeDevice: device,
    }));

    return [...tvItems, ...printerItems, ...smartHomeItems].sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  }, [printers, smartHomeDevices, tvDevices]);

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return allItems;
    }

    return allItems.filter(item => {
      const searchable = [
        item.name,
        item.description,
        item.tvDevice?.id,
        item.tvDevice?.ip,
        item.printerDevice?.id,
        item.printerDevice?.uri,
        item.smartHomeDevice?.device_id,
        item.smartHomeDevice?.entities.map(entity => entity.entity_id).join(' '),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return searchable.includes(query);
    });
  }, [allItems, searchQuery]);

  useEffect(() => {
    if (!selectedId) {
      return;
    }
    const stillExists = allItems.some(item => item.id === selectedId);
    if (!stillExists) {
      setSelectedId(null);
    }
  }, [allItems, selectedId]);

  const selectedItem = useMemo(
    () => allItems.find(item => item.id === selectedId) ?? null,
    [allItems, selectedId]
  );

  const tabs = useMemo<TabConfig[]>(
    () => [
      {
        id: 'details',
        label: 'Details',
        component: DeviceDetailsPanel,
      },
    ],
    []
  );

  const isLoading = tvLoading || printerLoading || smartHomeLoading || smartHomeInstalling;
  const combinedError = [tvError, printerError, smartHomeError].filter(Boolean).join(' | ') || null;

  return (
    <SearchListLayout selectedId={selectedId} onBack={() => setSelectedId(null)} className="h-full">
      <SearchList<UnifiedDevicesListItem>
        items={filteredItems}
        selectedId={selectedId}
        onSelect={setSelectedId}
        loading={isLoading}
        error={combinedError}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Search TVs, printers, and smart home devices"
        pageTitle="Devices"
        pageDescription="Unified inventory across TVs, printers, and smart home integrations."
        emptyStateTitle="No devices found"
        emptyStateDescription="No TVs, printers, or smart home devices are currently available."
        noResultsTitle="No matching devices"
        noResultsDescription="Try a broader search term."
        headerPrimaryActions={
          <button
            type="button"
            onClick={() => void refreshAllDevices()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/70 px-4 py-2 text-sm font-semibold text-slate-100 transition hover:border-slate-500/80 hover:text-white"
          >
            <RefreshCw size={16} /> Refresh
          </button>
        }
      />
      <DetailView<UnifiedDevicesListItem>
        item={selectedItem}
        tabs={tabs}
        actions={[]}
        title={selectedItem?.name ?? 'Device'}
        subtitle={selectedItem ? formatDetailSubtitle(selectedItem) : undefined}
        emptyStateTitle="Select a device"
        emptyStateDescription="Choose a device from the list to view details."
        onBack={() => setSelectedId(null)}
      />
    </SearchListLayout>
  );
}
