import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Home } from 'lucide-react';

type SmartHomeEntitySummary = {
  entity_id: string;
  state: string;
  capabilities?: Record<string, unknown>;
};

export type SmartHomeDeviceSummary = {
  device_id: string;
  name: string;
  manufacturer?: string;
  model?: string;
  entities: SmartHomeEntitySummary[];
};

type CapabilityEntry = {
  entityId: string;
  value: unknown;
};

type CapabilityClickPayload = {
  label: string;
  entries: CapabilityEntry[];
};

interface SmartHomeListCardProps {
  device: SmartHomeDeviceSummary;
  isSelected: boolean;
  onSelect: () => void;
  onCapabilityClick: (payload: CapabilityClickPayload) => void;
}

const MAX_CAPABILITIES = 6;
const CAPABILITY_LABEL_KEYS = {
  color_modes: 'devicesPage.connectedSmartHome.capabilityLabels.colorModes',
  effect_list: 'devicesPage.connectedSmartHome.capabilityLabels.effects',
  min_mireds: 'devicesPage.connectedSmartHome.capabilityLabels.minMireds',
  max_mireds: 'devicesPage.connectedSmartHome.capabilityLabels.maxMireds',
  brightness: 'devicesPage.connectedSmartHome.capabilityLabels.brightness',
  temperature: 'devicesPage.connectedSmartHome.capabilityLabels.colorTemp',
  supports_on_off: 'devicesPage.connectedSmartHome.capabilityLabels.onOff',
} as const;

const humanizeCapabilityKey = (value: string): string =>
  value
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, char => char.toUpperCase());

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

export const SmartHomeListCard = memo(function SmartHomeListCard({
  device,
  isSelected,
  onSelect,
  onCapabilityClick,
}: SmartHomeListCardProps) {
  const { t } = useTypedTranslation();
  const subtitle = [device.manufacturer, device.model].filter(Boolean).join(' · ');
  const capabilityMap = buildCapabilityMap(device.entities);
  const capabilityEntries = Array.from(capabilityMap.entries()).slice(0, MAX_CAPABILITIES);

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`group flex h-full w-full flex-col rounded-xl border p-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 ${
        isSelected
          ? 'border-emerald-400/50 bg-emerald-500/10'
          : 'border-slate-800/70 bg-slate-950/70 hover:border-emerald-400/30 hover:bg-slate-950/85'
      }`}
    >
      <div className="flex items-center gap-2">
        <Home className="h-4 w-4 text-emerald-200" />
        <span className="text-sm font-semibold text-slate-50 line-clamp-1">{device.name}</span>
      </div>
      <p className="mt-1 text-xs text-slate-400 line-clamp-1">{subtitle || device.device_id}</p>
      {capabilityEntries.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {capabilityEntries.map(([key, entries]) => (
            <span
              key={key}
              role="button"
              tabIndex={0}
              onClick={event => {
                event.stopPropagation();
                onCapabilityClick({
                  label:
                    key in CAPABILITY_LABEL_KEYS
                      ? t(CAPABILITY_LABEL_KEYS[key as keyof typeof CAPABILITY_LABEL_KEYS])
                      : humanizeCapabilityKey(key),
                  entries,
                });
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  event.stopPropagation();
                  onCapabilityClick({
                    label:
                      key in CAPABILITY_LABEL_KEYS
                        ? t(CAPABILITY_LABEL_KEYS[key as keyof typeof CAPABILITY_LABEL_KEYS])
                        : humanizeCapabilityKey(key),
                    entries,
                  });
                }
              }}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors border-slate-700/60 bg-slate-900/60 text-slate-300 hover:border-slate-600 hover:bg-slate-800/60 cursor-pointer"
            >
              {(key in CAPABILITY_LABEL_KEYS
                ? t(CAPABILITY_LABEL_KEYS[key as keyof typeof CAPABILITY_LABEL_KEYS])
                : humanizeCapabilityKey(key)) + ` (${entries.length})`}
            </span>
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
    </button>
  );
});
