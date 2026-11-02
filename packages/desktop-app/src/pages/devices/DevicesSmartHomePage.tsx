import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { PlugZap } from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import { DetailView, SearchList, SearchListLayout } from '../../components/layouts';
import type { BaseListItem, FooterAction, TabConfig } from '../../components/layouts';
import { executeTool } from '../../hooks/useToolsAPI';
import { SmartHomeDeviceSummary, SmartHomeListCard } from './components/SmartHomeListCard';

type SmartHomeDevice = SmartHomeDeviceSummary & {
  recommended?: Array<{
    domain: string;
    service: string;
    fields: string[];
  }>;
};

type SmartHomeListItem = BaseListItem & {
  device: SmartHomeDevice;
};

type Provider = {
  id: string;
  name: string;
  summary: string;
  steps: string[];
};

type ProviderListItem = BaseListItem & {
  provider: Provider;
};

const DeviceDetailsPanel = ({ item }: { item: SmartHomeListItem }) => {
  const { t } = useTypedTranslation();
  const device = item.device;
  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title={t('devicesPage.smartHome.deviceSummary.title')}
        description={t('devicesPage.smartHome.deviceSummary.description')}
      >
        <div className="grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.smartHome.labels.name')}
            </p>
            <p className="mt-1 text-slate-100">{device.name}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.smartHome.labels.manufacturer')}
            </p>
            <p className="mt-1 text-slate-100">{device.manufacturer ?? t('common.na')}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.smartHome.labels.model')}
            </p>
            <p className="mt-1 text-slate-100">{device.model ?? t('common.na')}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.smartHome.labels.entities')}
            </p>
            <p className="mt-1 text-slate-100">{device.entities.length}</p>
          </div>
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('devicesPage.smartHome.recommended.title')}
        description={t('devicesPage.smartHome.recommended.description')}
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
          <div className="text-sm text-slate-400">
            {t('devicesPage.smartHome.recommended.empty')}
          </div>
        )}
      </DetailSectionCard>
    </div>
  );
};

const DeviceEntitiesPanel = ({ item }: { item: SmartHomeListItem }) => {
  const { t } = useTypedTranslation();
  const device = item.device;
  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title={t('devicesPage.smartHome.entities.title')}
        description={t('devicesPage.smartHome.entities.description')}
      >
        {device.entities.length === 0 ? (
          <div className="text-sm text-slate-400">{t('devicesPage.smartHome.entities.empty')}</div>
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
    </div>
  );
};

export function DevicesSmartHomePage() {
  const { t } = useTypedTranslation();
  const [devices, setDevices] = useState<SmartHomeDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [enableDialogOpen, setEnableDialogOpen] = useState(false);
  const [providerSearch, setProviderSearch] = useState('');
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerLoading, setProviderLoading] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [providerPage, setProviderPage] = useState(1);
  const [integrationLoading, setIntegrationLoading] = useState(false);
  const [flowResponse, setFlowResponse] = useState<any | null>(null);
  const [capabilityDialog, setCapabilityDialog] = useState<{
    deviceName: string;
    label: string;
    entries: Array<{ entityId: string; value: unknown }>;
  } | null>(null);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const devicesCollected: SmartHomeDevice[] = [];
      let cursor: string | undefined = undefined;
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
          x_aglit_ai_tool_reason: 'UI: List smart home devices',
        });

        if (!result.success || !result.data) {
          throw new Error(result.error || t('devicesPage.smartHome.errors.loadDevicesFailed'));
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

      setDevices(devicesCollected);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const deviceItems = useMemo<SmartHomeListItem[]>(() => {
    const now = new Date().toISOString();
    return devices.map(device => ({
      id: device.device_id,
      name: device.name,
      description: [device.manufacturer, device.model].filter(Boolean).join(' · '),
      createdAt: now,
      device,
    }));
  }, [devices]);

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return deviceItems;
    return deviceItems.filter(item =>
      [
        item.name,
        item.description,
        item.device.device_id,
        ...item.device.entities.map(entity => entity.entity_id),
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
    return [
      {
        id: 'details',
        label: t('devicesPage.smartHome.tabs.details'),
        component: DeviceDetailsPanel,
      },
      {
        id: 'entities',
        label: t('devicesPage.smartHome.tabs.entities'),
        component: DeviceEntitiesPanel,
      },
    ];
  }, [selectedItem, t]);

  const loadProviders = useCallback(async () => {
    setProviderLoading(true);
    setProviderError(null);
    setFlowResponse(null);
    setProviderPage(1);

    try {
      const result = await executeTool({
        toolName: 'p1_device',
        args: {
          device: 'smart_home',
          action: 'list_providers',
          args: {},
        },
        x_aglit_ai_tool_reason: 'UI: List smart home providers',
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || t('devicesPage.smartHome.errors.loadProvidersFailed'));
      }

      const payload = result.data as {
        providers?: Array<{ id: string; name: string; description?: string }>;
      };

      const nextProviders =
        payload.providers?.map(provider => ({
          id: provider.id,
          name: provider.name,
          summary: provider.description || t('devicesPage.smartHome.providers.defaultSummary'),
          steps: [
            t('devicesPage.smartHome.providers.defaultSteps.step1'),
            t('devicesPage.smartHome.providers.defaultSteps.step2'),
            t('devicesPage.smartHome.providers.defaultSteps.step3'),
          ],
        })) ?? [];

      setProviders(nextProviders);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setProviderError(message);
    } finally {
      setProviderLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (enableDialogOpen) {
      void loadProviders();
    }
  }, [enableDialogOpen, loadProviders]);

  const providerItems = useMemo<ProviderListItem[]>(() => {
    const now = new Date().toISOString();
    return providers.map(provider => ({
      id: provider.id,
      name: provider.name,
      description: provider.summary,
      createdAt: now,
      icon: <PlugZap className="h-4 w-4" />,
      provider,
    }));
  }, [providers]);

  const filteredProviderItems = useMemo(() => {
    const query = providerSearch.trim().toLowerCase();
    if (!query) return providerItems;
    return providerItems.filter(item =>
      [item.name, item.description].filter(Boolean).join(' ').toLowerCase().includes(query)
    );
  }, [providerItems, providerSearch]);

  const providersPerPage = 4;
  const totalProviderPages = Math.max(
    1,
    Math.ceil(filteredProviderItems.length / providersPerPage)
  );
  const clampedProviderPage = Math.min(providerPage, totalProviderPages);

  const pagedProviderItems = useMemo(() => {
    const start = (clampedProviderPage - 1) * providersPerPage;
    return filteredProviderItems.slice(start, start + providersPerPage);
  }, [clampedProviderPage, filteredProviderItems]);

  const selectedProviderItem = useMemo(
    () => providerItems.find(item => item.id === selectedProviderId) ?? null,
    [providerItems, selectedProviderId]
  );

  useEffect(() => {
    setFlowResponse(null);
  }, [selectedProviderId]);

  const providerDetailTabs = useMemo<TabConfig[]>(() => {
    if (!selectedProviderItem) return [];
    return [
      {
        id: 'details',
        label: t('devicesPage.smartHome.tabs.details'),
        component: ({ item }: { item: ProviderListItem }) => {
          const flowType = typeof flowResponse?.type === 'string' ? flowResponse.type : null;
          const flowReason =
            flowResponse?.reason || flowResponse?.flow?.reason
              ? String(flowResponse?.reason || flowResponse?.flow?.reason)
              : null;

          let statusLabel = t('devicesPage.smartHome.providerDetails.status.notStarted.title');
          let statusDescription = t(
            'devicesPage.smartHome.providerDetails.status.notStarted.description'
          );
          let statusTone = 'border-slate-700/60 bg-slate-900/60 text-slate-200';

          if (flowResponse) {
            if (flowType === 'abort') {
              statusLabel = t('devicesPage.smartHome.providerDetails.status.needsAttention.title');
              statusDescription =
                flowReason === 'single_instance_allowed'
                  ? t(
                      'devicesPage.smartHome.providerDetails.status.needsAttention.alreadyConnected'
                    )
                  : flowReason
                    ? t('devicesPage.smartHome.providerDetails.status.needsAttention.flowStopped', {
                        reason: flowReason.replace(/_/g, ' '),
                      })
                    : t(
                        'devicesPage.smartHome.providerDetails.status.needsAttention.flowStoppedNoReason'
                      );
              statusTone = 'border-amber-500/40 bg-amber-500/10 text-amber-100';
            } else if (flowType === 'create_entry') {
              statusLabel = t('devicesPage.smartHome.providerDetails.status.connected.title');
              statusDescription = t(
                'devicesPage.smartHome.providerDetails.status.connected.description'
              );
              statusTone = 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100';
            } else {
              statusLabel = t('devicesPage.smartHome.providerDetails.status.actionRequired.title');
              statusDescription = t(
                'devicesPage.smartHome.providerDetails.status.actionRequired.description'
              );
              statusTone = 'border-sky-500/40 bg-sky-500/10 text-sky-100';
            }
          }

          return (
            <div className="space-y-6 py-6">
              <DetailSectionCard
                title={t('devicesPage.smartHome.providerDetails.integrationStatus.title')}
                description={t(
                  'devicesPage.smartHome.providerDetails.integrationStatus.description'
                )}
              >
                <div className={`rounded-xl border px-4 py-3 text-sm ${statusTone}`}>
                  <p className="text-xs uppercase tracking-[0.2em] text-slate-400">
                    {t('devicesPage.smartHome.providerDetails.integrationStatus.label')}
                  </p>
                  <p className="mt-1 text-base font-semibold">{statusLabel}</p>
                  <p className="mt-2 text-xs text-slate-300">{statusDescription}</p>
                </div>
              </DetailSectionCard>

              <DetailSectionCard
                title={t('devicesPage.smartHome.providerDetails.integrationSteps.title')}
                description={t(
                  'devicesPage.smartHome.providerDetails.integrationSteps.description'
                )}
              >
                <ol className="space-y-3 text-sm text-slate-300">
                  {item.provider.steps.map((step, index) => (
                    <li key={step} className="flex items-start gap-3">
                      <span className="mt-0.5 flex h-6 w-6 items-center justify-center rounded-full border border-slate-700/70 bg-slate-950/80 text-xs font-semibold text-slate-200">
                        {index + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </DetailSectionCard>

              {flowResponse && (
                <DetailSectionCard
                  title={t('devicesPage.smartHome.providerDetails.homeAssistantFlow.title')}
                  description={t(
                    'devicesPage.smartHome.providerDetails.homeAssistantFlow.description'
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {typeof flowResponse?.url === 'string' && flowResponse.url.length > 0 && (
                      <a
                        href={flowResponse.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center justify-center rounded-xl border border-sky-400/40 bg-sky-500/20 px-3 py-2 text-xs font-semibold text-sky-100 transition hover:border-sky-300/70 hover:text-sky-50"
                      >
                        {t(
                          'devicesPage.smartHome.providerDetails.homeAssistantFlow.openAuthentication'
                        )}
                      </a>
                    )}
                    {flowReason && (
                      <span className="rounded-full border border-slate-700/70 px-2 py-1 text-[11px] uppercase tracking-[0.2em] text-slate-400">
                        {flowReason.replace(/_/g, ' ')}
                      </span>
                    )}
                  </div>
                  <pre className="mt-3 whitespace-pre-wrap rounded-xl border border-slate-800/70 bg-slate-950/60 p-3 text-xs text-slate-300">
                    {JSON.stringify(flowResponse, null, 2)}
                  </pre>
                </DetailSectionCard>
              )}

              <DetailSectionCard
                title={t('devicesPage.smartHome.providerDetails.about.title')}
                description={t('devicesPage.smartHome.providerDetails.about.description')}
              >
                <p className="text-sm text-slate-300">{item.provider.summary}</p>
              </DetailSectionCard>
            </div>
          );
        },
      },
    ];
  }, [flowResponse, selectedProviderItem, t]);

  const providerFooterActions = useMemo<FooterAction[]>(
    () =>
      selectedProviderItem
        ? [
            {
              id: 'start-integration',
              label: t('devicesPage.smartHome.actions.startIntegration'),
              variant: 'primary',
              loading: integrationLoading,
              onClick: async () => {
                setFlowResponse(null);
                setProviderError(null);
                setIntegrationLoading(true);
                try {
                  const result = await executeTool({
                    toolName: 'p1_device',
                    args: {
                      device: 'smart_home',
                      action: 'start_integration',
                      args: { providerId: selectedProviderItem.provider.id },
                    },
                    x_aglit_ai_tool_reason: 'UI: Start smart home integration',
                  });

                  if (!result.success || !result.data) {
                    throw new Error(
                      result.error || t('devicesPage.smartHome.errors.startIntegrationFailed')
                    );
                  }

                  const payload = result.data as { flow?: any };
                  setFlowResponse(payload.flow ?? payload);
                } catch (err) {
                  const message = err instanceof Error ? err.message : String(err);
                  setProviderError(message);
                } finally {
                  setIntegrationLoading(false);
                }
              },
            },
            {
              id: 'refresh-devices',
              label: t('devicesPage.smartHome.actions.refreshDevices'),
              variant: 'secondary',
              onClick: () => void loadDevices(),
            },
          ]
        : [],
    [integrationLoading, loadDevices, selectedProviderItem, t]
  );

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedId} onBack={() => setSelectedId(null)}>
        <SearchList<SmartHomeListItem>
          items={filteredItems}
          selectedId={selectedId ?? undefined}
          onSelect={setSelectedId}
          loading={loading}
          error={error}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('devicesPage.smartHome.list.searchPlaceholder')}
          pageTitle={t('devicesPage.smartHome.list.pageTitle')}
          pageDescription={t('devicesPage.smartHome.list.pageDescription')}
          headerPrimaryActions={
            <button
              type="button"
              onClick={() => setEnableDialogOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30 focus:outline-none focus:ring-2 focus:ring-sky-400/50"
            >
              {t('common.action.add')}
            </button>
          }
          renderItem={(item, isSelected, onClick) => (
            <SmartHomeListCard
              device={item.device}
              isSelected={isSelected}
              onSelect={onClick}
              onCapabilityClick={payload =>
                setCapabilityDialog({
                  deviceName: item.device.name,
                  label: payload.label,
                  entries: payload.entries,
                })
              }
            />
          )}
          emptyStateTitle={t('devicesPage.smartHome.list.emptyStateTitle')}
          emptyStateDescription={t('devicesPage.smartHome.list.emptyStateDescription')}
          noResultsTitle={t('devicesPage.smartHome.list.noResultsTitle')}
          noResultsDescription={t('devicesPage.smartHome.list.noResultsDescription')}
        />

        <DetailView<SmartHomeListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={[]}
          title={selectedItem?.name}
          subtitle={selectedItem?.description}
          emptyStateTitle={t('devicesPage.smartHome.detail.emptyStateTitle')}
          emptyStateDescription={t('devicesPage.smartHome.detail.emptyStateDescription')}
          onBack={() => setSelectedId(null)}
        />
      </SearchListLayout>

      <Dialog
        isOpen={enableDialogOpen}
        onClose={() => setEnableDialogOpen(false)}
        title={t('devicesPage.smartHome.providersDialog.title')}
        description={t('devicesPage.smartHome.providersDialog.description')}
        showHeaderIcon={false}
        maxWidth="5xl"
      >
        <div className="space-y-6">
          <div className="rounded-2xl border border-slate-800/70 bg-slate-950/70 px-5 py-4">
            <div className="flex items-start gap-3">
              <div className="mt-1 rounded-xl border border-sky-400/30 bg-sky-500/10 p-2 text-sky-100">
                <PlugZap className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-100">
                  {t('devicesPage.smartHome.providersDialog.bannerTitle')}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {t('devicesPage.smartHome.providersDialog.bannerDescription')}
                </p>
              </div>
            </div>
          </div>

          <SearchListLayout
            selectedId={selectedProviderId}
            onBack={() => setSelectedProviderId(null)}
          >
            <SearchList<ProviderListItem>
              items={pagedProviderItems}
              selectedId={selectedProviderId ?? undefined}
              onSelect={setSelectedProviderId}
              loading={providerLoading}
              error={providerError}
              searchQuery={providerSearch}
              onSearchChange={query => {
                setProviderSearch(query);
                setProviderPage(1);
              }}
              searchPlaceholder={t('devicesPage.smartHome.providersList.searchPlaceholder')}
              pageTitle={t('devicesPage.smartHome.providersList.pageTitle')}
              pageDescription={t('devicesPage.smartHome.providersList.pageDescription')}
              emptyStateTitle={t('devicesPage.smartHome.providersList.emptyStateTitle')}
              emptyStateDescription={t('devicesPage.smartHome.providersList.emptyStateDescription')}
              noResultsTitle={t('devicesPage.smartHome.providersList.noResultsTitle')}
              noResultsDescription={t('devicesPage.smartHome.providersList.noResultsDescription')}
              footerActions={[
                {
                  id: 'providers-prev',
                  label: t('common.action.previous'),
                  variant: 'secondary',
                  disabled: clampedProviderPage <= 1,
                  onClick: () => setProviderPage(page => Math.max(1, page - 1)),
                },
                {
                  id: 'providers-next',
                  label: t('devicesPage.smartHome.providersList.nextWithPage', {
                    current: clampedProviderPage,
                    total: totalProviderPages,
                  }),
                  variant: 'secondary',
                  disabled: clampedProviderPage >= totalProviderPages,
                  onClick: () => setProviderPage(page => Math.min(totalProviderPages, page + 1)),
                },
              ]}
            />

            <DetailView<ProviderListItem>
              item={selectedProviderItem}
              tabs={providerDetailTabs}
              actions={[]}
              title={selectedProviderItem?.name}
              subtitle={selectedProviderItem?.description}
              emptyStateTitle={t('devicesPage.smartHome.providersDetail.emptyStateTitle')}
              emptyStateDescription={t(
                'devicesPage.smartHome.providersDetail.emptyStateDescription'
              )}
              onBack={() => setSelectedProviderId(null)}
              footerRightActions={providerFooterActions}
            />
          </SearchListLayout>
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
                        ? t('devicesPage.smartHome.capabilities.supported')
                        : t('devicesPage.smartHome.capabilities.notSupported')
                      : entry.value === null || entry.value === undefined
                        ? t('common.na')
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
