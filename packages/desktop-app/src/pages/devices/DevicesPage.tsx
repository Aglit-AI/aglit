import { useCallback, useEffect, useMemo, useState } from 'react';

import { AppWindow, Monitor, PlayCircle } from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import { ListCard } from '../../components/ListCard';
import { DetailView, SearchList, SearchListLayout } from '../../components/layouts';
import type { BaseListItem, TabConfig } from '../../components/layouts';
import { executeTool } from '../../hooks/useToolsAPI';
import { usePageStore } from '../../stores/pageStore';
import { type TvDevice, useTvStore } from '../../stores/tvStore';

type TvApp = {
  id: string;
  name: string;
};

type DevicesListItem = BaseListItem & {
  tvDevice: TvDevice;
};

const CRUNCHYROLL_ANDROID_PACKAGE = 'com.crunchyroll.crunchyroid';
const CRUNCHYROLL_ROKU_APP_ID = '2595';
const CRUNCHYROLL_TOOL_ID = 'custom_web_crunchyroll';

const formatDeviceName = (device: TvDevice): string => {
  return device.name || device.model || device.product || device.device || device.id;
};

const formatDeviceSubtitle = (device: TvDevice): string => {
  const platform = device.platform === 'roku' ? 'Roku' : 'Android TV';
  const connection = device.ip ? `${device.ip}${device.port ? `:${device.port}` : ''}` : device.id;
  return `${platform} · ${connection}`;
};

const needsPairing = (device: TvDevice): boolean => {
  return device.platform === 'androidtv' && device.status !== 'device' && !device.remotePaired;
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
          {device.mac && (
            <div className="sm:col-span-2">
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">MAC</p>
              <p className="mt-1 text-slate-100">{device.mac}</p>
            </div>
          )}
        </div>
      </DetailSectionCard>
    </div>
  );
};

const DeviceAppsPanel = ({ item }: { item: DevicesListItem }) => {
  const device = item.tvDevice;
  const apps = useMemo(() => getDeviceApps(device), [device]);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const setToolPageToolId = usePageStore(state => state.setToolPageToolId);

  const handleOpenApp = useCallback(
    async (appId: string) => {
      await executeTool({
        toolName: 'p1_device',
        args: {
          device: 'tv',
          action: 'launch_app',
          args: {
            deviceId: device.id,
            packageName: appId,
          },
        },
        x_aglit_ai_tool_reason: 'UI: Launch TV app',
      });
    },
    [device.id]
  );

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard title="Installed apps" description="Apps discovered on this device.">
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

export function DevicesPage() {
  const devices = useTvStore(state => state.devices);
  const loading = useTvStore(state => state.loading);
  const error = useTvStore(state => state.error);
  const loadTvs = useTvStore(state => state.loadTvs);
  const lastFetchedAt = useTvStore(state => state.lastFetchedAt);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [pairingDevice, setPairingDevice] = useState<DevicesListItem | null>(null);
  const [isPairDialogOpen, setIsPairDialogOpen] = useState(false);
  const [pairingIp, setPairingIp] = useState('');
  const [pairingPort, setPairingPort] = useState('');
  const [connectPort, setConnectPort] = useState('5555');
  const [pairingCode, setPairingCode] = useState('');
  const [pairingStatus, setPairingStatus] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [checkingBusy, setCheckingBusy] = useState(false);

  const loadDevices = useCallback(async () => {
    await loadTvs({ includePackages: true, includeMdns: true, mdnsTimeoutMs: 800 });
  }, [loadTvs]);

  useEffect(() => {
    const isFresh = lastFetchedAt ? Date.now() - lastFetchedAt < 30_000 : false;
    if (!isFresh) {
      void loadDevices();
    }
  }, [lastFetchedAt, loadDevices]);

  const deviceItems = useMemo(() => {
    const now = new Date().toISOString();
    return devices.map(device => ({
      id: device.id,
      name: formatDeviceName(device),
      description: formatDeviceSubtitle(device),
      icon: <Monitor className="h-4 w-4" />,
      createdAt: now,
      tvDevice: device,
    }));
  }, [devices]);

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return deviceItems;
    return deviceItems.filter(item =>
      [item.name, item.description, item.tvDevice.id]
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

  const openPairDialog = useCallback((item: DevicesListItem) => {
    const device = item.tvDevice;
    setPairingDevice(item);
    setSelectedId(item.id);
    setPairingIp(device.ip ?? '');
    setPairingPort(
      device.pairingPort ? String(device.pairingPort) : device.port ? String(device.port) : ''
    );
    setConnectPort('5555');
    setPairingCode('');
    setPairingStatus(null);
    setIsPairDialogOpen(true);
  }, []);

  const closePairDialog = useCallback(() => {
    setIsPairDialogOpen(false);
    setPairingDevice(null);
    setPairingStatus(null);
  }, []);

  const handlePairDevice = useCallback(async () => {
    if (!pairingIp || !pairingPort || !pairingCode) {
      setPairingStatus('Enter the IP, pairing port, and pairing code first.');
      return;
    }

    const isRemotePairing =
      pairingDevice?.tvDevice.remoteAvailable || pairingDevice?.tvDevice.status === 'mdns';
    setPairingBusy(true);
    setPairingStatus(null);
    try {
      await executeTool({
        toolName: 'p1_device',
        args: {
          device: 'tv',
          action: 'pair',
          args: {
            ip: pairingIp,
            port: Number(pairingPort),
            pairingPort: Number(pairingPort),
            pairingCode,
            pairingProtocol: isRemotePairing ? 'androidtv-remote' : 'adb',
          },
        },
        x_aglit_ai_tool_reason: 'UI: Pair Android TV device',
      });
      setPairingStatus(
        isRemotePairing
          ? 'Remote pairing sent. Approve on TV, then click "Check pairing".'
          : 'Pairing request sent. Click "Check pairing" once the TV confirms.'
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setPairingStatus(message);
    } finally {
      setPairingBusy(false);
    }
  }, [pairingCode, pairingDevice, pairingIp, pairingPort]);

  const handleCheckPairing = useCallback(async () => {
    if (!pairingIp || !connectPort) {
      setPairingStatus('Enter the IP and connect port to check pairing.');
      return;
    }

    const isRemotePairing =
      pairingDevice?.tvDevice.remoteAvailable || pairingDevice?.tvDevice.status === 'mdns';
    setCheckingBusy(true);
    setPairingStatus(null);
    try {
      if (!isRemotePairing) {
        await executeTool({
          toolName: 'p1_device',
          args: {
            device: 'tv',
            action: 'connect',
            args: {
              ip: pairingIp,
              port: Number(connectPort),
            },
          },
          x_aglit_ai_tool_reason: 'UI: Connect Android TV device',
        });
      }
      const refreshed = await loadTvs({
        includePackages: true,
        includeMdns: true,
        mdnsTimeoutMs: 800,
      });
      const matched = refreshed.find(device => device.ip === pairingIp);
      if (matched && (matched.status === 'device' || matched.remotePaired)) {
        setPairingStatus(
          matched.remotePaired ? 'Remote pairing complete.' : 'Pairing complete. ADB is connected.'
        );
      } else {
        setPairingStatus('Still not connected. Confirm pairing on the TV, then try again.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setPairingStatus(message);
    } finally {
      setCheckingBusy(false);
    }
  }, [connectPort, loadTvs, pairingDevice, pairingIp]);

  const renderDeviceItem = useCallback(
    (item: DevicesListItem, _isSelected: boolean, onClick: () => void) => {
      const device = item.tvDevice;
      const requiresPairing = needsPairing(device);
      const actionLabel = requiresPairing ? 'Pair' : 'Configure';
      const badges = requiresPairing ? ['Needs Pairing'] : undefined;
      return (
        <ListCard
          key={item.id}
          id={item.id}
          title={item.name}
          description={item.description}
          icon={item.icon}
          badges={badges}
          actionLabel={actionLabel}
          onClick={() => {
            if (requiresPairing) {
              openPairDialog(item);
              return;
            }
            onClick();
          }}
        />
      );
    },
    [openPairDialog]
  );

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedId} onBack={() => setSelectedId(null)}>
        <SearchList<DevicesListItem>
          items={filteredItems}
          selectedId={selectedId ?? undefined}
          onSelect={setSelectedId}
          loading={loading}
          error={error}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search devices"
          pageTitle="Devices"
          pageDescription="Connected TVs available to automation tools."
          emptyStateTitle="No devices"
          emptyStateDescription="Connect a TV to see it here."
          noResultsTitle="No matching devices"
          noResultsDescription="Try another search term."
          renderItem={renderDeviceItem}
        />

        <DetailView<DevicesListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={[]}
          title={selectedItem?.name}
          subtitle={selectedItem ? formatDeviceSubtitle(selectedItem.tvDevice) : undefined}
          emptyStateTitle="Select a TV"
          emptyStateDescription="Choose a device to view details and apps."
          onBack={() => setSelectedId(null)}
        />
      </SearchListLayout>

      <Dialog
        isOpen={isPairDialogOpen}
        onClose={closePairDialog}
        title={
          pairingDevice ? `Pair ${formatDeviceName(pairingDevice.tvDevice)}` : 'Pair Android TV'
        }
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800/70 bg-slate-950/70 p-4 text-xs text-slate-400">
            Pair from Android TV: Settings → Developer options → Wireless debugging → Pair device.
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              IP Address
            </label>
            <input
              type="text"
              value={pairingIp}
              onChange={e => setPairingIp(e.target.value)}
              placeholder="192.168.1.50"
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              Pairing Port
            </label>
            <input
              type="text"
              value={pairingPort}
              onChange={e => setPairingPort(e.target.value)}
              placeholder="Pairing port"
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              Pairing Code
            </label>
            <input
              type="text"
              value={pairingCode}
              onChange={e => setPairingCode(e.target.value)}
              placeholder="6-digit code"
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              Connect Port
            </label>
            <input
              type="text"
              value={connectPort}
              onChange={e => setConnectPort(e.target.value)}
              placeholder="5555"
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
            <p className="mt-1 text-xs text-slate-500">
              Use the wireless debugging connect port shown on the TV.
            </p>
          </div>

          {pairingStatus && (
            <div className="rounded-xl border border-slate-800/70 bg-slate-950/70 px-3 py-2 text-xs text-slate-300">
              {pairingStatus}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={closePairDialog}
              className="rounded-xl border border-slate-700/60 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800/80 transition-colors duration-200"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handlePairDevice}
              disabled={pairingBusy || !pairingIp || !pairingPort || !pairingCode}
              className="rounded-xl border border-sky-400/40 bg-sky-500/20 px-4 py-2 text-sm font-medium text-sky-100 transition-colors duration-200 hover:border-sky-400/60 hover:bg-sky-500/30 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {pairingBusy ? 'Pairing...' : 'Pair'}
            </button>
            <button
              type="button"
              onClick={handleCheckPairing}
              disabled={checkingBusy || !pairingIp || !connectPort}
              className="rounded-xl border border-slate-700/60 px-4 py-2 text-sm font-medium text-slate-200 transition-colors duration-200 hover:bg-slate-800/80 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {checkingBusy ? 'Checking...' : 'Check pairing'}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
