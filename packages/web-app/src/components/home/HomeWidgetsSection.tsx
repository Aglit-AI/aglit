import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { ChartColumn, Link2, Loader2, X } from 'lucide-react';

import { APP_CHAT_BASE_URL } from '../../config';
import {
  invokeRemoteRuntime,
  isRemoteSessionSetupRequiredError,
} from '../../utils/remoteSessionApi';
import { MarkdownRenderer } from '../MarkdownRenderer';

type WidgetDataDocument = {
  schemaVersion: string;
  widgetId: string;
  updatedAt: string;
  status: 'ok' | 'stale' | 'error' | 'loading';
  payload?: unknown;
  error?: string;
  media?: Array<{
    id?: string;
    label?: string;
    type?: string;
    url?: string;
    path?: string;
    mimeType?: string;
    description?: string;
    thumbnailUrl?: string;
  }>;
};

type HomeWidgetItem = {
  id: string;
  originalId: string;
  name: string;
  description?: string;
  primitive: 'line_chart' | 'bar_chart' | 'csv_preview' | 'metric_tiles' | 'markdown_text';
  icon?: string;
  iconUrl?: string;
  dataFilePath: string;
  updateTaskId?: string;
  refreshIntervalMinutes?: number;
  staleAfterMinutes?: number;
  order?: number;
  enabled?: boolean;
  tags?: string[];
  readOnly: true;
  managedSource: Record<string, unknown>;
  managedSourceUrl?: string;
  data: WidgetDataDocument | null;
  dataError?: string;
  media?: Array<{
    id: string;
    label?: string;
    type?: string;
    url: string;
    mimeType?: string;
    description?: string;
    thumbnailUrl?: string;
  }>;
};

type HomeWidgetsResponse = {
  success: boolean;
  workspaceId?: string;
  widgets?: HomeWidgetItem[];
  generatedAt?: string;
};

type Point = { x: string; y: number };
type MetricTile = { label: string; value: string | number; delta?: string; unit?: string };
const ROOT_AGENT_ID = 'root-agent';
const SUPPORTED_WIDGET_PRIMITIVES = new Set<HomeWidgetItem['primitive']>([
  'line_chart',
  'bar_chart',
  'csv_preview',
  'metric_tiles',
  'markdown_text',
]);

const normalizeMarkdownContent = (payload: unknown): string | null => {
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  const record = asRecord(payload);
  if (!record) {
    return null;
  }

  const candidates = [record.markdown, record.content, record.text];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }

  return null;
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const toNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
};

const normalizePoints = (payload: unknown): Point[] => {
  const record = asRecord(payload);
  const rawSeries = Array.isArray(record?.series) ? record.series : [];
  const firstSeries = rawSeries.find(series => asRecord(series)?.points);
  const points = Array.isArray(asRecord(firstSeries)?.points)
    ? (asRecord(firstSeries)?.points as unknown[])
    : [];

  return points
    .map(point => {
      const pointRecord = asRecord(point);
      const x = typeof pointRecord?.x === 'string' ? pointRecord.x : '';
      const y = toNumber(pointRecord?.y);
      if (!x || y === null) {
        return null;
      }
      return { x, y };
    })
    .filter((entry): entry is Point => entry !== null);
};

const normalizeBars = (payload: unknown): Array<{ label: string; value: number }> => {
  const record = asRecord(payload);
  const directBars = Array.isArray(record?.bars) ? record.bars : [];
  const normalizedDirect = directBars
    .map(bar => {
      const barRecord = asRecord(bar);
      const label = typeof barRecord?.label === 'string' ? barRecord.label : '';
      const value = toNumber(barRecord?.value);
      if (!label || value === null) {
        return null;
      }
      return { label, value };
    })
    .filter((entry): entry is { label: string; value: number } => entry !== null);
  if (normalizedDirect.length > 0) {
    return normalizedDirect;
  }

  const categories = Array.isArray(record?.categories)
    ? (record?.categories as unknown[])
        .map(entry => (typeof entry === 'string' ? entry : ''))
        .filter(Boolean)
    : [];
  const series = Array.isArray(record?.series) ? record.series : [];
  const firstSeries = asRecord(series[0]);
  const values = Array.isArray(firstSeries?.values)
    ? (firstSeries.values as unknown[]).map(toNumber)
    : [];

  const bars: Array<{ label: string; value: number }> = [];
  for (let index = 0; index < categories.length; index += 1) {
    const value = values[index];
    if (value === null || typeof value !== 'number') {
      continue;
    }
    bars.push({
      label: categories[index] || `#${index + 1}`,
      value,
    });
  }
  return bars;
};

const normalizeTiles = (payload: unknown): MetricTile[] => {
  const record = asRecord(payload);
  const directLabel = typeof record?.label === 'string' ? record.label.trim() : '';
  const directValue = record?.value;
  if (directLabel && (typeof directValue === 'string' || typeof directValue === 'number')) {
    return [
      {
        label: directLabel,
        value: directValue,
        ...(typeof record?.delta === 'string' ? { delta: record.delta } : {}),
        ...(typeof record?.unit === 'string' ? { unit: record.unit } : {}),
      },
    ];
  }

  const tiles = Array.isArray(record?.tiles) ? record.tiles : [];
  return tiles
    .map(tile => {
      const tileRecord = asRecord(tile);
      const label = typeof tileRecord?.label === 'string' ? tileRecord.label : '';
      const valueRaw = tileRecord?.value;
      if (!label || (typeof valueRaw !== 'string' && typeof valueRaw !== 'number')) {
        return null;
      }
      const normalized: MetricTile = {
        label,
        value: valueRaw,
      };
      if (typeof tileRecord?.delta === 'string') {
        normalized.delta = tileRecord.delta;
      }
      if (typeof tileRecord?.unit === 'string') {
        normalized.unit = tileRecord.unit;
      }
      return normalized;
    })
    .filter((entry): entry is MetricTile => entry !== null);
};

const normalizeCsvTable = (
  payload: unknown,
  maxRows: number
): { columns: string[]; rows: Array<Array<string | number>> } | null => {
  const record = asRecord(payload);
  const columns = Array.isArray(record?.columns)
    ? (record.columns as unknown[])
        .map(entry => (typeof entry === 'string' ? entry : ''))
        .filter(Boolean)
    : [];
  const rowsRaw = Array.isArray(record?.rows) ? (record.rows as unknown[]) : [];
  const rows = rowsRaw
    .slice(0, maxRows)
    .map(row =>
      Array.isArray(row) ? row.slice(0, 8).map(value => (value as string | number) ?? '') : []
    )
    .filter(row => row.length > 0);

  if (columns.length === 0 || rows.length === 0) {
    return null;
  }
  return { columns: columns.slice(0, 8), rows };
};

const metricLabelTagPrefix = 'metric_label:';

const getMetricTileLabelFilter = (tags: string[] | undefined): string | null => {
  if (!Array.isArray(tags)) {
    return null;
  }
  const match = tags.find(
    tag => typeof tag === 'string' && tag.toLowerCase().startsWith(metricLabelTagPrefix)
  );
  if (!match) {
    return null;
  }
  const label = match.slice(metricLabelTagPrefix.length).trim();
  return label.length > 0 ? label : null;
};

const selectMetricTiles = (tiles: MetricTile[], widget: HomeWidgetItem): MetricTile[] => {
  const labelFilter = getMetricTileLabelFilter(widget.tags);
  if (!labelFilter) {
    return tiles;
  }
  const filter = labelFilter.toLowerCase();
  const filtered = tiles.filter(tile => {
    const label = tile.label.toLowerCase();
    return label.includes(filter) || filter.includes(label);
  });
  return filtered.length > 0 ? filtered : tiles;
};

const hasLinkWidgetTag = (widget: HomeWidgetItem): boolean =>
  Array.isArray(widget.tags) &&
  widget.tags.some(
    tag => typeof tag === 'string' && ['links', 'link_widget'].includes(tag.trim().toLowerCase())
  );

const toAbsoluteWidgetUrl = (value: string): string | null => {
  try {
    return new URL(value, APP_CHAT_BASE_URL).toString();
  } catch {
    return null;
  }
};

function SimpleLineChart({ points, heightClass }: { points: Point[]; heightClass: string }) {
  const { t } = useTranslation();
  if (points.length === 0) {
    return <div className="text-[11px] text-slate-500">{t('home.widgets.noChartData')}</div>;
  }

  const values = points.map(point => point.y);
  const minY = Math.min(...values);
  const maxY = Math.max(...values);
  const yRange = maxY - minY || 1;
  const width = 240;
  const height = 100;
  const path = points
    .map((point, index) => {
      const x = points.length === 1 ? 0 : (index / (points.length - 1)) * width;
      const y = height - ((point.y - minY) / yRange) * (height - 8) - 4;
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(' ');

  return (
    <div
      className={`${heightClass} overflow-hidden rounded-lg border border-slate-800/90 bg-slate-950/80`}
    >
      <svg viewBox={`0 0 ${width} ${height}`} className="h-full w-full">
        <path d={path} fill="none" stroke="#38bdf8" strokeWidth="2.4" />
      </svg>
    </div>
  );
}

function SimpleBarChart({
  bars,
  heightClass,
}: {
  bars: Array<{ label: string; value: number }>;
  heightClass: string;
}) {
  const { t } = useTranslation();
  if (bars.length === 0) {
    return <div className="text-[11px] text-slate-500">{t('home.widgets.noChartData')}</div>;
  }
  const sampled = bars.slice(-10);
  const maxValue = Math.max(...sampled.map(entry => entry.value), 1);
  return (
    <div className="space-y-1">
      <div
        className={`${heightClass} flex items-end gap-1 rounded-lg border border-slate-800/90 bg-slate-950/80 p-2`}
      >
        {sampled.map((bar, index) => {
          const heightPercent = Math.max(8, (bar.value / maxValue) * 100);
          return (
            <div key={`${bar.label}-${index}`} className="flex h-full flex-1 items-end">
              <div
                className="w-full rounded-sm bg-cyan-400/85"
                style={{ height: `${heightPercent}%` }}
                title={`${bar.label}: ${bar.value}`}
              />
            </div>
          );
        })}
      </div>
      <div className="grid grid-cols-5 gap-1 text-[9px] text-slate-500">
        {sampled.slice(0, 5).map((bar, index) => (
          <span key={`${bar.label}-label-${index}`} className="truncate">
            {bar.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function WidgetCardContent({ widget }: { widget: HomeWidgetItem }) {
  const { t } = useTranslation();
  const statusError = widget.dataError || widget.data?.error;
  if (statusError) {
    return <div className="line-clamp-4 text-[11px] text-rose-300">{statusError}</div>;
  }

  const payload = widget.data?.payload;

  if (widget.primitive === 'markdown_text') {
    const markdown = normalizeMarkdownContent(payload);
    if (!markdown) {
      return (
        <div className="text-[11px] text-slate-500">{t('home.widgets.noMarkdownContent')}</div>
      );
    }
    return (
      <div className="max-h-28 overflow-hidden rounded-lg border border-slate-800/90 bg-slate-950/80 px-2 py-1.5">
        <MarkdownRenderer content={markdown} className="text-[11px] text-slate-200" />
      </div>
    );
  }

  if (widget.primitive === 'metric_tiles') {
    const tiles = selectMetricTiles(normalizeTiles(payload), widget);
    if (tiles.length === 0) {
      return <div className="text-[11px] text-slate-500">{t('home.widgets.noMetricData')}</div>;
    }
    return (
      <div className="grid grid-cols-2 gap-1.5">
        {tiles.slice(0, 4).map(tile => (
          <div
            key={`${widget.id}:${tile.label}`}
            className="rounded-md border border-slate-800/90 bg-slate-950/80 px-2 py-1.5"
          >
            <div className="truncate text-[10px] text-slate-400">{tile.label}</div>
            <div className="truncate text-xs font-semibold text-slate-100">
              {tile.value}
              {tile.unit ? ` ${tile.unit}` : ''}
              {tile.delta ? (
                <span className="ml-1 text-[10px] font-medium text-slate-400">{tile.delta}</span>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (widget.primitive === 'csv_preview') {
    const csv = normalizeCsvTable(payload, 3);
    if (!csv) {
      return <div className="text-[11px] text-slate-500">{t('home.widgets.noTablePreview')}</div>;
    }
    return (
      <div className="overflow-hidden rounded-lg border border-slate-800/90 bg-slate-950/80">
        <table className="w-full table-fixed text-[10px]">
          <thead>
            <tr className="bg-slate-900/90 text-slate-300">
              {csv.columns.slice(0, 3).map(column => (
                <th key={column} className="truncate px-2 py-1 text-left font-medium">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {csv.rows.slice(0, 3).map((row, index) => (
              <tr key={`row-${index}`} className="border-t border-slate-800/80 text-slate-400">
                {row.slice(0, 3).map((cell, cellIndex) => (
                  <td key={`cell-${index}-${cellIndex}`} className="truncate px-2 py-1">
                    {String(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (widget.primitive === 'bar_chart') {
    const bars = normalizeBars(payload);
    return <SimpleBarChart bars={bars} heightClass="h-24" />;
  }

  const points = normalizePoints(payload).slice(-24);
  return <SimpleLineChart points={points} heightClass="h-24" />;
}

function WidgetDetailDialog({ widget, onClose }: { widget: HomeWidgetItem; onClose: () => void }) {
  const { t } = useTranslation();
  const payload = widget.data?.payload;
  const statusError = widget.dataError || widget.data?.error;

  const csv = widget.primitive === 'csv_preview' ? normalizeCsvTable(payload, 25) : null;
  const tiles =
    widget.primitive === 'metric_tiles' ? selectMetricTiles(normalizeTiles(payload), widget) : [];
  const bars = widget.primitive === 'bar_chart' ? normalizeBars(payload) : [];
  const points = widget.primitive === 'line_chart' ? normalizePoints(payload).slice(-64) : [];
  const markdown = widget.primitive === 'markdown_text' ? normalizeMarkdownContent(payload) : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
      <div className="relative w-full max-w-5xl rounded-xl border border-slate-700/70 bg-slate-950 p-4 shadow-2xl">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3 top-3 inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-700/80 bg-slate-900 text-slate-200 hover:border-slate-600"
          aria-label={t('home.widgets.detail.closeAriaLabel')}
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-3 pr-10">
          <h3 className="text-base font-semibold text-slate-100">{widget.name}</h3>
          {widget.description ? (
            <p className="mt-1 text-sm text-slate-400">{widget.description}</p>
          ) : null}
        </div>

        {statusError ? (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
            {statusError}
          </div>
        ) : null}

        {!statusError && widget.primitive === 'line_chart' ? (
          <SimpleLineChart points={points} heightClass="h-[340px]" />
        ) : null}
        {!statusError && widget.primitive === 'bar_chart' ? (
          <SimpleBarChart bars={bars} heightClass="h-[340px]" />
        ) : null}
        {!statusError && widget.primitive === 'metric_tiles' ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {tiles.map(tile => (
              <div
                key={`${widget.id}:${tile.label}`}
                className="rounded-md border border-slate-800/90 bg-slate-950/80 px-3 py-2"
              >
                <div className="truncate text-xs text-slate-400">{tile.label}</div>
                <div className="truncate text-base font-semibold text-slate-100">
                  {tile.value}
                  {tile.unit ? ` ${tile.unit}` : ''}
                  {tile.delta ? (
                    <span className="ml-1 text-sm font-medium text-slate-400">{tile.delta}</span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {!statusError && widget.primitive === 'csv_preview' ? (
          csv ? (
            <div className="max-h-[420px] overflow-auto rounded-lg border border-slate-800/90 bg-slate-950/80">
              <table className="w-full table-auto text-xs">
                <thead>
                  <tr className="bg-slate-900/90 text-slate-300">
                    {csv.columns.map(column => (
                      <th
                        key={column}
                        className="whitespace-nowrap px-2 py-1.5 text-left font-medium"
                      >
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {csv.rows.map((row, rowIndex) => (
                    <tr
                      key={`csv-row-${rowIndex}`}
                      className="border-t border-slate-800/80 text-slate-300"
                    >
                      {csv.columns.map((_, colIndex) => (
                        <td key={`csv-cell-${rowIndex}-${colIndex}`} className="px-2 py-1.5">
                          {row[colIndex] !== undefined ? String(row[colIndex]) : ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-sm text-slate-400">{t('home.widgets.detail.noTableData')}</div>
          )
        ) : null}
        {!statusError && widget.primitive === 'markdown_text' ? (
          markdown ? (
            <div className="max-h-[420px] overflow-auto rounded-lg border border-slate-800/90 bg-slate-950/80 p-3">
              <MarkdownRenderer content={markdown} className="text-sm text-slate-100" />
            </div>
          ) : (
            <div className="text-sm text-slate-400">{t('home.widgets.noMarkdownContent')}</div>
          )
        ) : null}
      </div>
    </div>
  );
}

export function HomeWidgetsSection({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const [widgets, setWidgets] = useState<HomeWidgetItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedWidgetId, setExpandedWidgetId] = useState<string | null>(null);

  const loadWidgets = useCallback(async () => {
    if (!enabled) {
      setWidgets([]);
      setError(null);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const response = await invokeRemoteRuntime<
        typeof RuntimeApiEndpoint.LIST_WORKSPACE_HOME_WIDGETS,
        HomeWidgetsResponse
      >(RuntimeApiEndpoint.LIST_WORKSPACE_HOME_WIDGETS, {
        input: {},
        query: {
          agentId: ROOT_AGENT_ID,
        },
      });
      if (!response?.success) {
        throw new Error(t('home.widgets.loadError'));
      }
      setWidgets(Array.isArray(response.widgets) ? response.widgets : []);
    } catch (loadError) {
      if (isRemoteSessionSetupRequiredError(loadError)) {
        setWidgets([]);
        setError(null);
        return;
      }
      setError(loadError instanceof Error ? loadError.message : t('home.widgets.loadError'));
      setWidgets([]);
    } finally {
      setIsLoading(false);
    }
  }, [enabled, t]);

  useEffect(() => {
    if (!enabled) {
      setWidgets([]);
      setError(null);
      return;
    }
    void loadWidgets();
    const interval = window.setInterval(() => {
      void loadWidgets();
    }, 60_000);
    return () => {
      window.clearInterval(interval);
    };
  }, [enabled, loadWidgets]);

  const visibleWidgets = useMemo(() => {
    return widgets
      .filter(widget => widget.enabled !== false)
      .filter(widget => SUPPORTED_WIDGET_PRIMITIVES.has(widget.primitive))
      .sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
  }, [widgets]);

  const expandedWidget = useMemo(
    () => visibleWidgets.find(widget => widget.id === expandedWidgetId) ?? null,
    [expandedWidgetId, visibleWidgets]
  );

  if (!enabled) {
    return null;
  }

  if (isLoading && visibleWidgets.length === 0) {
    return (
      <div className="inline-flex items-center gap-2 text-xs text-slate-400">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t('home.widgets.loading')}
      </div>
    );
  }

  if (error && visibleWidgets.length === 0) {
    return <div className="line-clamp-2 text-xs text-rose-300">{error}</div>;
  }

  if (visibleWidgets.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <ChartColumn className="h-4 w-4 text-sky-400" />
        <div>
          <h2 className="text-base font-semibold text-slate-50">{t('home.widgets.title')}</h2>
          <p className="text-xs text-slate-400">{t('home.widgets.subtitle')}</p>
        </div>
      </div>

      <div className="overflow-x-auto pb-2 -mx-6 px-6 sm:-mx-10 sm:px-10 lg:-mx-16 lg:px-16">
        <div className="flex gap-2.5" style={{ minWidth: 'min-content' }}>
          {visibleWidgets.map(widget => (
            <article
              key={widget.id}
              onClick={() => setExpandedWidgetId(widget.id)}
              className="relative w-[17rem] shrink-0 cursor-pointer rounded-xl border border-sky-400/25 bg-slate-950/70 p-2 transition hover:border-sky-400/45"
            >
              <div className="mb-2 min-w-0">
                <h3 className="truncate text-xs font-semibold text-slate-100">{widget.name}</h3>
                {widget.description ? (
                  <p className="mt-1 line-clamp-1 text-[11px] text-slate-400">
                    {widget.description}
                  </p>
                ) : null}
              </div>

              <WidgetCardContent widget={widget} />

              {hasLinkWidgetTag(widget) &&
              Array.isArray(widget.media) &&
              widget.media.length > 0 ? (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {widget.media.slice(0, 3).map(media => {
                    const href = toAbsoluteWidgetUrl(media.url);
                    if (!href) {
                      return null;
                    }
                    return (
                      <button
                        key={`${widget.id}:${media.id}`}
                        type="button"
                        onClick={event => {
                          event.stopPropagation();
                          window.open(href, '_blank', 'noopener,noreferrer');
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700/70 bg-slate-900/80 px-2 py-1 text-[10px] text-slate-300 hover:border-slate-600/80 hover:text-slate-100"
                        title={media.label || media.description || href}
                      >
                        <Link2 className="h-3 w-3" />
                        <span className="max-w-[9rem] truncate">
                          {media.label || t('home.widgets.mediaFallback')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      </div>

      {expandedWidget ? (
        <WidgetDetailDialog widget={expandedWidget} onClose={() => setExpandedWidgetId(null)} />
      ) : null}
    </div>
  );
}
