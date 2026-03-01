import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { Home, RefreshCcw } from 'lucide-react';

import { DetailSectionCard } from '../../../components/DetailSectionCard';
import { Dialog } from '../../../components/Dialog';
import { executeTool } from '../../../hooks/useToolsAPI';

type SmartHomeEntitySummary = {
  entity_id: string;
  domain: string;
  state: string;
  capabilities?: Record<string, unknown>;
};

type SmartHomeDeviceSummary = {
  device_id: string;
  name: string;
  manufacturer?: string;
  model?: string;
  entities: SmartHomeEntitySummary[];
};

type ListDevicesResponse = {
  devices?: SmartHomeDeviceSummary[];
  nextCursor?: string;
};

const MAX_ENTITIES_PREVIEW = 6;
const MAX_CAPABILITIES = 8;

type CapabilityEntry = {
  entityId: string;
  value: unknown;
};

type CapabilityDialogState = {
  deviceName: string;
  label: string;
  entries: CapabilityEntry[];
};

const CAPABILITY_LABEL_KEYS = {
  color_modes: 'devicesPage.connectedSmartHome.capabilityLabels.colorModes',
  effect_list: 'devicesPage.connectedSmartHome.capabilityLabels.effects',
  min_mireds: 'devicesPage.connectedSmartHome.capabilityLabels.minMireds',
  max_mireds: 'devicesPage.connectedSmartHome.capabilityLabels.maxMireds',
  brightness: 'devicesPage.connectedSmartHome.capabilityLabels.brightness',
  temperature: 'devicesPage.connectedSmartHome.capabilityLabels.colorTemp',
  supports_on_off: 'devicesPage.connectedSmartHome.capabilityLabels.onOff',
} as const;

const CAPABILITY_FALLBACK_LABELS: Record<string, string> = {
  color_modes: 'Color modes',
  effect_list: 'Effects',
  min_mireds: 'Min mireds',
  max_mireds: 'Max mireds',
  brightness: 'Brightness',
  temperature: 'Color temp',
  supports_on_off: 'On/Off',
};

const formatLastUpdated = (value: Date | null, fallbackValue: string): string => {
  if (!value) {
    return fallbackValue;
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(value);
  } catch {
    return value.toLocaleTimeString();
  }
};

const buildSearchText = (device: SmartHomeDeviceSummary): string => {
  const entityText = device.entities.map(entity => entity.entity_id).join(' ');
  return [device.name, device.manufacturer, device.model, entityText]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
};

const formatCapabilityValue = (
  value: unknown,
  labels: { supported: string; notSupported: string; na: string; unavailable: string }
): string => {
  if (value === null || value === undefined) {
    return labels.na;
  }
  if (Array.isArray(value)) {
    return value.join(', ');
  }
  if (typeof value === 'boolean') {
    return value ? labels.supported : labels.notSupported;
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return labels.unavailable;
    }
  }
  return String(value);
};

const buildCapabilityMap = (entities: SmartHomeEntitySummary[]) => {
  const map = new Map<string, CapabilityEntry[]>();
  for (const entity of entities) {
    const capabilities = entity.capabilities ?? {};
    Object.entries(capabilities).forEach(([key, value]) => {
      const list = map.get(key) ?? [];
      list.push({ entityId: entity.entity_id, value });
      map.set(key, list);
    });
  }
  return map;
};

export function ConnectedSmartHomeCard({ refreshKey = 0 }: { refreshKey?: number }) {
  const { t } = useTypedTranslation();
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<SmartHomeDeviceSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [capabilityDialog, setCapabilityDialog] = useState<CapabilityDialogState | null>(null);

  const loadDevices = useCallback(
    async (mode: 'replace' | 'append') => {
      if (mode === 'append') {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }

      try {
        const result = await executeTool({
          toolName: 'p1_device',
          args: {
            device: 'smart_home',
            action: 'list_devices',
            args: {
              limit: 50,
              cursor: mode === 'append' ? nextCursor : undefined,
            },
          },
          x_aglit_ai_tool_reason: 'UI: List smart home devices',
        });

        if (!result.success || !result.data) {
          throw new Error(result.error || t('devicesPage.connectedSmartHome.errors.loadFailed'));
        }

        const payload = result.data as ListDevicesResponse;
        const list = Array.isArray(payload.devices) ? payload.devices : [];

        setDevices(prev => (mode === 'append' ? [...prev, ...list] : list));
        setNextCursor(payload.nextCursor);
        setLastUpdated(new Date());
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [nextCursor, t]
  );

  useEffect(() => {
    void loadDevices('replace');
  }, [loadDevices, refreshKey]);

  const filteredDevices = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return devices;
    }
    return devices.filter(device => buildSearchText(device).includes(query));
  }, [devices, searchQuery]);

  const emptyState = useMemo(() => {
    if (loading) {
      return t('devicesPage.connectedSmartHome.emptyState.loading');
    }
    if (error) {
      return t('devicesPage.connectedSmartHome.emptyState.error');
    }
    if (searchQuery.trim().length > 0) {
      return t('devicesPage.connectedSmartHome.emptyState.noMatches');
    }
    return t('devicesPage.connectedSmartHome.emptyState.noneDetected');
  }, [error, loading, searchQuery, t]);

  const capabilityLabels = useMemo(
    () => ({
      color_modes: t(CAPABILITY_LABEL_KEYS.color_modes),
      effect_list: t(CAPABILITY_LABEL_KEYS.effect_list),
      min_mireds: t(CAPABILITY_LABEL_KEYS.min_mireds),
      max_mireds: t(CAPABILITY_LABEL_KEYS.max_mireds),
      brightness: t(CAPABILITY_LABEL_KEYS.brightness),
      temperature: t(CAPABILITY_LABEL_KEYS.temperature),
      supports_on_off: t(CAPABILITY_LABEL_KEYS.supports_on_off),
    }),
    [t]
  );

  return (
    <DetailSectionCard
      title={t('devicesPage.connectedSmartHome.title')}
      description={t('devicesPage.connectedSmartHome.description')}
      headerRight={
        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span>
            {t('devicesPage.connectedSmartHome.updatedAt', {
              value: formatLastUpdated(lastUpdated, t('common.na')),
            })}
          </span>
          <button
            type="button"
            onClick={() => void loadDevices('replace')}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-full border border-slate-700/60 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-500/70 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCcw className="h-3.5 w-3.5" />
            {t('common.action.refresh')}
          </button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <input
          type="text"
          value={searchQuery}
          onChange={event => setSearchQuery(event.target.value)}
          placeholder={t('devicesPage.connectedSmartHome.searchPlaceholder')}
          className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-4 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-400/60 focus:outline-none"
        />

        {error && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {filteredDevices.length === 0 ? (
          <div className="flex items-center gap-2 text-sm text-slate-400">
            <Home className="h-4 w-4" />
            <span>{emptyState}</span>
          </div>
        ) : (
          <div className="grid gap-3">
            {filteredDevices.map(device => {
              const previewEntities = device.entities.slice(0, MAX_ENTITIES_PREVIEW);
              const overflowCount = device.entities.length - previewEntities.length;
              const subtitle = [device.manufacturer, device.model].filter(Boolean).join(' · ');
              const capabilityMap = buildCapabilityMap(device.entities);
              const capabilityEntries = Array.from(capabilityMap.entries()).slice(
                0,
                MAX_CAPABILITIES
              );

              return (
                <div
                  key={device.device_id}
                  className="flex flex-col gap-2 rounded-2xl border border-slate-800/60 bg-slate-950/50 px-4 py-3 text-sm text-slate-200"
                >
                  <div className="flex flex-col gap-1">
                    <p className="font-medium text-slate-100">{device.name}</p>
                    <p className="text-xs text-slate-500">{subtitle || device.device_id}</p>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs text-slate-300">
                    {previewEntities.map(entity => (
                      <span
                        key={entity.entity_id}
                        className="rounded-full border border-slate-700/60 px-2 py-0.5 text-slate-300"
                      >
                        {entity.entity_id} · {entity.state}
                      </span>
                    ))}
                    {overflowCount > 0 && (
                      <span className="rounded-full border border-slate-700/60 px-2 py-0.5 text-slate-400">
                        +{overflowCount} more
                      </span>
                    )}
                  </div>
                  {capabilityEntries.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {capabilityEntries.map(([key, entries]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() =>
                            setCapabilityDialog({
                              deviceName: device.name,
                              label:
                                capabilityLabels[key as keyof typeof capabilityLabels] ??
                                CAPABILITY_FALLBACK_LABELS[key] ??
                                key,
                              entries,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors border-slate-700/60 bg-slate-900/60 text-slate-300 hover:border-slate-600 hover:bg-slate-800/60"
                        >
                          {(capabilityLabels[key as keyof typeof capabilityLabels] ??
                            CAPABILITY_FALLBACK_LABELS[key] ??
                            key) + ` (${entries.length})`}
                        </button>
                      ))}
                      {capabilityMap.size > MAX_CAPABILITIES && (
                        <span className="inline-flex items-center rounded-full border border-slate-700/60 px-2 py-0.5 text-[10px] text-slate-400">
                          {t('devicesPage.connectedSmartHome.moreCount', {
                            count: capabilityMap.size - MAX_CAPABILITIES,
                          })}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {nextCursor && (
          <button
            type="button"
            onClick={() => void loadDevices('append')}
            disabled={loadingMore}
            className="inline-flex items-center justify-center rounded-xl border border-slate-700/60 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-slate-500/80 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loadingMore
              ? t('devicesPage.connectedSmartHome.loadingMore')
              : t('devicesPage.connectedSmartHome.loadMore')}
          </button>
        )}
      </div>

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
                  {formatCapabilityValue(entry.value, {
                    supported: t('devicesPage.connectedSmartHome.capabilityValue.supported'),
                    notSupported: t('devicesPage.connectedSmartHome.capabilityValue.notSupported'),
                    na: t('common.na'),
                    unavailable: t('devicesPage.connectedSmartHome.capabilityValue.unavailable'),
                  })}
                </p>
              </div>
            ))}
          </div>
        ) : null}
      </Dialog>
    </DetailSectionCard>
  );
}
