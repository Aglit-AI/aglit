import { type TypedTFunction, useTypedTranslation } from '@/i18n';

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

const formatDeviceSubtitle = (device: TvDevice, t: TypedTFunction): string => {
  const platform =
    device.platform === 'roku'
      ? t('devicesPage.tv.platform.roku')
      : t('devicesPage.tv.platform.androidTv');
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
  const { t } = useTypedTranslation();
  const device = item.tvDevice;
  const platformLabel =
    device.platform === 'roku'
      ? t('devicesPage.tv.platform.roku')
      : device.platform === 'androidtv'
        ? t('devicesPage.tv.platform.androidTv')
        : (device.platform ?? t('common.status.unknown'));

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title={t('devicesPage.tv.setupChecklist.title')}
        description={t('devicesPage.tv.setupChecklist.description')}
      >
        {device.platform === 'roku' ? (
          <ul className="space-y-1 text-sm text-slate-300">
            <li>{t('devicesPage.tv.setupChecklist.roku.step1')}</li>
            <li>{t('devicesPage.tv.setupChecklist.roku.step2')}</li>
            <li>{t('devicesPage.tv.setupChecklist.roku.step3')}</li>
          </ul>
        ) : (
          <ul className="space-y-1 text-sm text-slate-300">
            <li>{t('devicesPage.tv.setupChecklist.android.step1')}</li>
            <li>{t('devicesPage.tv.setupChecklist.android.step2')}</li>
            <li>{t('devicesPage.tv.setupChecklist.android.step3')}</li>
          </ul>
        )}
      </DetailSectionCard>

      <DetailSectionCard
        title={t('devicesPage.tv.deviceStatus.title')}
        description={t('devicesPage.tv.deviceStatus.description')}
      >
        <div className="grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.tv.labels.name')}
            </p>
            <p className="mt-1 text-slate-100">{formatDeviceName(device)}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.tv.labels.status')}
            </p>
            <p className="mt-1 text-slate-100">{device.status}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.tv.labels.platform')}
            </p>
            <p className="mt-1 text-slate-100">{platformLabel}</p>
          </div>
          {device.platform === 'androidtv' && (
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
                {t('devicesPage.tv.labels.adb')}
              </p>
              <p className="mt-1 text-slate-100">
                {device.adbEnabled ? t('common.status.enabled') : t('common.status.disabled')}
              </p>
            </div>
          )}
          {device.mac && (
            <div className="sm:col-span-2">
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
                {t('devicesPage.tv.labels.mac')}
              </p>
              <p className="mt-1 text-slate-100">{device.mac}</p>
            </div>
          )}
        </div>
      </DetailSectionCard>
    </div>
  );
};

const DeviceAppsPanel = ({ item }: { item: DevicesListItem }) => {
  const { t } = useTypedTranslation();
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
      <DetailSectionCard
        title={t('devicesPage.tv.installedApps.title')}
        description={t('devicesPage.tv.installedApps.description')}
      >
        {apps.length === 0 ? (
          <div className="text-sm text-slate-400">{t('devicesPage.tv.installedApps.empty')}</div>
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
                      {t('devicesPage.tv.installedApps.open')}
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
                        {t('devicesPage.tv.installedApps.tools')}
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

export function DevicesTvPage() {
  const { t } = useTypedTranslation();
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
      description: formatDeviceSubtitle(device, t),
      icon: <Monitor className="h-4 w-4" />,
      createdAt: now,
      tvDevice: device,
    }));
  }, [devices, t]);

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
        label: t('devicesPage.tv.tabs.details'),
        component: DeviceDetailsPanel,
      },
      {
        id: 'apps',
        label: t('devicesPage.tv.tabs.apps'),
        component: DeviceAppsPanel,
      },
    ];
  }, [selectedItem, t]);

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
      setPairingStatus(t('devicesPage.tv.pair.status.enterIpPairPortCode'));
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
          ? t('devicesPage.tv.pair.status.remoteSent')
          : t('devicesPage.tv.pair.status.requestSent')
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setPairingStatus(message);
    } finally {
      setPairingBusy(false);
    }
  }, [pairingCode, pairingDevice, pairingIp, pairingPort, t]);

  const handleCheckPairing = useCallback(async () => {
    if (!pairingIp || !connectPort) {
      setPairingStatus(t('devicesPage.tv.pair.status.enterIpConnectPort'));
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
          matched.remotePaired
            ? t('devicesPage.tv.pair.status.remoteComplete')
            : t('devicesPage.tv.pair.status.pairingComplete')
        );
      } else {
        setPairingStatus(t('devicesPage.tv.pair.status.notConnectedYet'));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setPairingStatus(message);
    } finally {
      setCheckingBusy(false);
    }
  }, [connectPort, loadTvs, pairingDevice, pairingIp, t]);

  const renderDeviceItem = useCallback(
    (item: DevicesListItem, _isSelected: boolean, onClick: () => void) => {
      const device = item.tvDevice;
      const requiresPairing = needsPairing(device);
      const actionLabel = requiresPairing
        ? t('devicesPage.tv.list.actionPair')
        : t('common.action.configure');
      const badges = requiresPairing ? [t('devicesPage.tv.list.badgeNeedsPairing')] : undefined;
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
    [openPairDialog, t]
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
          searchPlaceholder={t('devicesPage.tv.list.searchPlaceholder')}
          pageTitle={t('devicesPage.tv.list.pageTitle')}
          pageDescription={t('devicesPage.tv.list.pageDescription')}
          emptyStateTitle={t('devicesPage.tv.list.emptyStateTitle')}
          emptyStateDescription={t('devicesPage.tv.list.emptyStateDescription')}
          noResultsTitle={t('devicesPage.tv.list.noResultsTitle')}
          noResultsDescription={t('devicesPage.tv.list.noResultsDescription')}
          renderItem={renderDeviceItem}
        />

        <DetailView<DevicesListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={[]}
          title={selectedItem?.name}
          subtitle={selectedItem ? formatDeviceSubtitle(selectedItem.tvDevice, t) : undefined}
          emptyStateTitle={t('devicesPage.tv.detail.emptyStateTitle')}
          emptyStateDescription={t('devicesPage.tv.detail.emptyStateDescription')}
          onBack={() => setSelectedId(null)}
        />
      </SearchListLayout>

      <Dialog
        isOpen={isPairDialogOpen}
        onClose={closePairDialog}
        title={
          pairingDevice
            ? t('devicesPage.tv.pair.dialogTitleWithName', {
                name: formatDeviceName(pairingDevice.tvDevice),
              })
            : t('devicesPage.tv.pair.dialogTitleDefault')
        }
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800/70 bg-slate-950/70 p-4 text-xs text-slate-400">
            {t('devicesPage.tv.pair.instructions')}
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              {t('devicesPage.tv.pair.ipAddress')}
            </label>
            <input
              type="text"
              value={pairingIp}
              onChange={e => setPairingIp(e.target.value)}
              placeholder={t('devicesPage.tv.pair.ipPlaceholder')}
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              {t('devicesPage.tv.pair.pairingPort')}
            </label>
            <input
              type="text"
              value={pairingPort}
              onChange={e => setPairingPort(e.target.value)}
              placeholder={t('devicesPage.tv.pair.pairingPortPlaceholder')}
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              {t('devicesPage.tv.pair.pairingCode')}
            </label>
            <input
              type="text"
              value={pairingCode}
              onChange={e => setPairingCode(e.target.value)}
              placeholder={t('devicesPage.tv.pair.pairingCodePlaceholder')}
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              {t('devicesPage.tv.pair.connectPort')}
            </label>
            <input
              type="text"
              value={connectPort}
              onChange={e => setConnectPort(e.target.value)}
              placeholder={t('devicesPage.tv.pair.connectPortPlaceholder')}
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
            <p className="mt-1 text-xs text-slate-500">
              {t('devicesPage.tv.pair.connectPortHint')}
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
              {t('common.action.close')}
            </button>
            <button
              type="button"
              onClick={handlePairDevice}
              disabled={pairingBusy || !pairingIp || !pairingPort || !pairingCode}
              className="rounded-xl border border-sky-400/40 bg-sky-500/20 px-4 py-2 text-sm font-medium text-sky-100 transition-colors duration-200 hover:border-sky-400/60 hover:bg-sky-500/30 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {pairingBusy ? t('devicesPage.tv.pair.pairingBusy') : t('devicesPage.tv.pair.pair')}
            </button>
            <button
              type="button"
              onClick={handleCheckPairing}
              disabled={checkingBusy || !pairingIp || !connectPort}
              className="rounded-xl border border-slate-700/60 px-4 py-2 text-sm font-medium text-slate-200 transition-colors duration-200 hover:bg-slate-800/80 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {checkingBusy ? t('common.status.checking') : t('devicesPage.tv.pair.checkPairing')}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
