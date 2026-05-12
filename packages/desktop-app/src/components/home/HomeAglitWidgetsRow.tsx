/* eslint-disable max-lines */
import {
  type RefObject,
  type WheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import { buildWorkspaceHomeWidgetsPath } from '@aglit-ai/types';
import { ChartColumn, Link2, X } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { typedApi } from '../../api/desktop-api';
import {
  getDesktopLocalPackageResourceUrl,
  getScopedPackageResourceUrl,
} from '../../config/api';
import { isRemoteRuntimeScoped } from '../../config/remote-runtime';
import { useRendererCoolingMode } from '../../hooks/useRendererCoolingMode';
import { scheduleForegroundResume } from '../../utils/foregroundResume';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { SecureImage } from '../shared/SecureMedia';

const isElectronDesktopShell = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI);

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

type HomeWidgetsScopeFilter = {
  kind: 'all' | 'default' | 'reference' | 'team' | 'company' | 'organization';
  scopeId?: string;
};

type Point = { x: string; y: number };
type MetricTile = { label: string; value: string | number; delta?: string; unit?: string };
type LineChartLabelMode = 'axis' | 'tooltip';

const syntheticWindowPointPattern = /^last_(\d+)([hd])_total$/i;
const homeWidgetSnapshotCache = new Map<string, HomeWidgetItem[]>();

const shouldUseLocalVanityDirectHomeWidgetsFetch = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return (
    !isRemoteRuntimeScoped() &&
    (hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost'))
  );
};

const getHomeWidgetScopeCacheKey = (scopeFilter?: HomeWidgetsScopeFilter): string => {
  const kind = scopeFilter?.kind ?? 'all';
  const scopeId = typeof scopeFilter?.scopeId === 'string' ? scopeFilter.scopeId.trim() : '';
  return scopeId ? `${kind}:${scopeId}` : kind;
};

const formatTooltipValueLabel = (value: unknown): string => {
  if (Array.isArray(value)) {
    return value.map(item => String(item ?? '')).join(', ');
  }
  return String(value ?? '');
};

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
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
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

const parsePointDateValue = (value: string): Date | null => {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d{13}$/.test(trimmed)) {
    const millis = Number(trimmed);
    return Number.isFinite(millis) ? new Date(millis) : null;
  }

  if (/^\d{10}$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? new Date(seconds * 1000) : null;
  }

  const parsedMillis = Date.parse(trimmed);
  if (Number.isNaN(parsedMillis)) {
    return null;
  }
  return new Date(parsedMillis);
};

const parseSyntheticWindowPoint = (
  value: string,
  referenceTimestamp?: string
): { start: Date; end: Date } | null => {
  const match = value.trim().match(syntheticWindowPointPattern);
  if (!match) {
    return null;
  }

  const span = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  if (!Number.isFinite(span) || span <= 0 || (unit !== 'h' && unit !== 'd')) {
    return null;
  }

  const referenceDate = parsePointDateValue(referenceTimestamp ?? '') ?? new Date();
  const end = new Date(referenceDate);
  const start = new Date(referenceDate);
  if (unit === 'd') {
    start.setDate(start.getDate() - Math.max(0, span - 1));
  } else {
    start.setHours(start.getHours() - span);
  }

  return { start, end };
};

const formatDateLabel = (
  date: Date,
  locale: string,
  mode: LineChartLabelMode,
  includeTime: boolean
): string => {
  const options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
  };
  if (mode === 'tooltip') {
    options.year = 'numeric';
  }
  if (includeTime) {
    options.hour = 'numeric';
    if (mode === 'tooltip') {
      options.minute = '2-digit';
    }
  }
  const formatter = new Intl.DateTimeFormat(locale || undefined, options);
  return formatter.format(date);
};

const formatWindowLabel = (
  start: Date,
  end: Date,
  locale: string,
  mode: LineChartLabelMode,
  includeTime: boolean
): string => {
  const startLabel = formatDateLabel(start, locale, mode, includeTime);
  const endLabel = formatDateLabel(end, locale, mode, includeTime);
  return startLabel === endLabel ? startLabel : `${startLabel} - ${endLabel}`;
};

const formatLineChartPointLabel = (
  value: unknown,
  locale: string,
  mode: LineChartLabelMode,
  referenceTimestamp?: string
): string => {
  const raw = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  if (!raw) {
    return '';
  }

  const syntheticWindow = parseSyntheticWindowPoint(raw, referenceTimestamp);
  if (syntheticWindow) {
    const includeTime = /h_total$/i.test(raw);
    return formatWindowLabel(syntheticWindow.start, syntheticWindow.end, locale, mode, includeTime);
  }

  const parsedDate = parsePointDateValue(raw);
  if (!parsedDate) {
    return raw;
  }

  const includeTime = /t|:\d{2}/i.test(raw);
  return formatDateLabel(parsedDate, locale, mode, includeTime);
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

const normalizeCsvPreview = (
  payload: unknown
): { columns: string[]; rows: Array<Array<string | number>> } | null => {
  const record = asRecord(payload);
  const columns = Array.isArray(record?.columns)
    ? (record.columns as unknown[])
        .map(entry => (typeof entry === 'string' ? entry : ''))
        .filter(Boolean)
    : [];
  const rowsRaw = Array.isArray(record?.rows) ? (record.rows as unknown[]) : [];
  const rows = rowsRaw
    .slice(0, 3)
    .map(row =>
      Array.isArray(row) ? row.slice(0, 4).map(value => (value as string | number) ?? '') : []
    )
    .filter(row => row.length > 0);

  if (columns.length === 0 || rows.length === 0) {
    return null;
  }
  return { columns: columns.slice(0, 4), rows };
};

const normalizeCsvTable = (
  payload: unknown
): { columns: string[]; rows: Array<Array<string | number>> } | null => {
  const record = asRecord(payload);
  const columns = Array.isArray(record?.columns)
    ? (record.columns as unknown[])
        .map(entry => (typeof entry === 'string' ? entry : ''))
        .filter(Boolean)
    : [];
  const rowsRaw = Array.isArray(record?.rows) ? (record.rows as unknown[]) : [];
  const rows = rowsRaw
    .map(row => (Array.isArray(row) ? row.map(value => (value as string | number) ?? '') : []))
    .filter(row => row.length > 0);

  if (columns.length === 0 || rows.length === 0) {
    return null;
  }
  return { columns, rows };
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

const widgetHasRenderablePayload = (widget: HomeWidgetItem, payload: unknown): boolean => {
  if (widget.primitive === 'line_chart') {
    return normalizePoints(payload).length > 0;
  }
  if (widget.primitive === 'bar_chart') {
    return normalizeBars(payload).length > 0;
  }
  if (widget.primitive === 'metric_tiles') {
    return selectMetricTiles(normalizeTiles(payload), widget).length > 0;
  }
  if (widget.primitive === 'csv_preview') {
    return normalizeCsvPreview(payload) !== null;
  }
  return normalizeMarkdownContent(payload) !== null;
};

const normalizeScopeToken = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const widgetMatchesScope = (
  widget: HomeWidgetItem,
  scopeFilter: HomeWidgetsScopeFilter | undefined
): boolean => {
  const kind = scopeFilter?.kind ?? 'all';
  if (kind === 'all') {
    return true;
  }

  const managedSource = asRecord(widget.managedSource);
  if (kind === 'default') {
    const workspaceId =
      typeof managedSource?.workspaceId === 'string' ? managedSource.workspaceId.trim() : '';
    return workspaceId.length === 0;
  }
  if (!managedSource) {
    return false;
  }

  if (kind === 'team') {
    return normalizeScopeToken(managedSource.teamId) === normalizeScopeToken(scopeFilter?.scopeId);
  }
  if (kind === 'reference') {
    return (
      normalizeScopeToken(managedSource.workspaceId) === normalizeScopeToken(scopeFilter?.scopeId)
    );
  }
  if (kind === 'company') {
    return (
      normalizeScopeToken(managedSource.companyId) === normalizeScopeToken(scopeFilter?.scopeId)
    );
  }
  return (
    normalizeScopeToken(managedSource.organizationId) === normalizeScopeToken(scopeFilter?.scopeId)
  );
};

const normalizeWidgetAssetUrl = (
  url: string | undefined,
  workspaceId?: string | null
): string | undefined => {
  if (typeof url !== 'string' || url.trim().length === 0) {
    return undefined;
  }
  if (!url.startsWith('/system/package-resources/')) {
    return url;
  }
  if (isRemoteRuntimeScoped()) {
    return getScopedPackageResourceUrl(url, workspaceId);
  }
  return getDesktopLocalPackageResourceUrl(url);
};

const normalizeWidgetAssetUrls = (
  widget: HomeWidgetItem,
  scopedWorkspaceId: string | null
): HomeWidgetItem => {
  const managedSource = asRecord(widget.managedSource);
  const managedSourceWorkspaceId =
    typeof managedSource?.workspaceId === 'string' && managedSource.workspaceId.trim().length > 0
      ? managedSource.workspaceId.trim()
      : null;
  const fallbackWorkspaceId = managedSourceWorkspaceId || scopedWorkspaceId;

  return {
    ...widget,
    iconUrl: normalizeWidgetAssetUrl(widget.iconUrl, fallbackWorkspaceId),
    media: Array.isArray(widget.media)
      ? widget.media.map(media => ({
          ...media,
          url: normalizeWidgetAssetUrl(media.url, fallbackWorkspaceId) ?? media.url,
          ...(typeof media.thumbnailUrl === 'string'
            ? {
                thumbnailUrl:
                  normalizeWidgetAssetUrl(media.thumbnailUrl, fallbackWorkspaceId) ??
                  media.thumbnailUrl,
              }
            : {}),
        }))
      : widget.media,
  };
};

function MiniLineChart({
  points,
  referenceTimestamp,
}: {
  points: Point[];
  referenceTimestamp?: string;
}) {
  const { t, i18n } = useTranslation();

  if (points.length === 0) {
    return <div className="text-[11px] text-slate-500">{t('home.widgets.noChartData')}</div>;
  }

  return (
    <div className="h-24 w-full rounded-lg border border-slate-800/90 bg-slate-950/80 px-1 py-0.5">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 6, right: 10, left: 0, bottom: 2 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
          <XAxis
            dataKey="x"
            tickFormatter={value =>
              formatLineChartPointLabel(value, i18n.language, 'axis', referenceTimestamp)
            }
            tick={{ fill: '#94a3b8', fontSize: 9 }}
            tickLine={false}
            axisLine={{ stroke: '#334155' }}
            minTickGap={12}
          />
          <YAxis
            tick={{ fill: '#94a3b8', fontSize: 9 }}
            tickLine={false}
            axisLine={{ stroke: '#334155' }}
            width={28}
          />
          <Tooltip
            formatter={(value: unknown) => [
              formatTooltipValueLabel(value),
              t('home.widgets.tooltip.valueLabel'),
            ]}
            labelFormatter={label =>
              t('home.widgets.tooltip.xLabel', {
                label: formatLineChartPointLabel(
                  label,
                  i18n.language,
                  'tooltip',
                  referenceTimestamp
                ),
              })
            }
            contentStyle={{
              backgroundColor: 'rgba(2,6,23,0.95)',
              border: '1px solid #334155',
              borderRadius: '8px',
              color: '#e2e8f0',
              fontSize: '11px',
            }}
          />
          <Line
            type="monotone"
            dataKey="y"
            stroke="#38bdf8"
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 3.5 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function MiniBarChart({ bars }: { bars: Array<{ label: string; value: number }> }) {
  const { t } = useTranslation();

  if (bars.length === 0) {
    return <div className="text-[11px] text-slate-500">{t('home.widgets.noChartData')}</div>;
  }
  return (
    <div className="space-y-1">
      <div className="h-24 rounded-lg border border-slate-800/90 bg-slate-950/80 px-1 py-0.5">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={bars.slice(0, 8)} margin={{ top: 6, right: 10, left: 0, bottom: 2 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
            <XAxis
              dataKey="label"
              tick={{ fill: '#94a3b8', fontSize: 9 }}
              tickLine={false}
              axisLine={{ stroke: '#334155' }}
              minTickGap={10}
              tickFormatter={value =>
                typeof value === 'string' && value.length > 8 ? `${value.slice(0, 8)}…` : value
              }
            />
            <YAxis
              tick={{ fill: '#94a3b8', fontSize: 9 }}
              tickLine={false}
              axisLine={{ stroke: '#334155' }}
              width={28}
            />
            <Tooltip
              formatter={(value: unknown) => [
                formatTooltipValueLabel(value),
                t('home.widgets.tooltip.valueLabel'),
              ]}
              labelFormatter={label => t('home.widgets.tooltip.xLabel', { label: String(label) })}
              contentStyle={{
                backgroundColor: 'rgba(2,6,23,0.95)',
                border: '1px solid #334155',
                borderRadius: '8px',
                color: '#e2e8f0',
                fontSize: '11px',
              }}
            />
            <Bar dataKey="value" fill="#22d3ee" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function CsvPreviewTable({
  csv,
}: {
  csv: { columns: string[]; rows: Array<Array<string | number>> };
}) {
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

function WidgetCardContent({ widget }: { widget: HomeWidgetItem }) {
  const { t } = useTranslation();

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
    const singleMetric = getMetricTileLabelFilter(widget.tags);
    if (singleMetric) {
      const tile = tiles[0];
      return (
        <div className="px-1 py-1">
          <div className="truncate text-[10px] text-slate-400">{tile.label}</div>
          <div className="truncate text-sm font-semibold text-slate-100">
            {tile.value}
            {tile.unit ? ` ${tile.unit}` : ''}
            {tile.delta ? (
              <span className="ml-1 text-[11px] font-medium text-slate-400">{tile.delta}</span>
            ) : null}
          </div>
        </div>
      );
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
    const csv = normalizeCsvPreview(payload);
    if (!csv) {
      return <div className="text-[11px] text-slate-500">{t('home.widgets.noTablePreview')}</div>;
    }
    return <CsvPreviewTable csv={csv} />;
  }

  if (widget.primitive === 'bar_chart') {
    const bars = normalizeBars(payload).slice(-12);
    return <MiniBarChart bars={bars} />;
  }

  const points = normalizePoints(payload).slice(-24);
  return <MiniLineChart points={points} referenceTimestamp={widget.data?.updatedAt} />;
}

function WidgetDetailDialog({
  widget,
  csvPage,
  onCsvPageChange,
  onClose,
}: {
  widget: HomeWidgetItem;
  csvPage: number;
  onCsvPageChange: (page: number) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const payload = widget.data?.payload;
  const statusError = widget.dataError || widget.data?.error;
  const showData = !statusError || widgetHasRenderablePayload(widget, payload);
  const csvPageSize = 12;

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
          <p className="mt-1 text-[11px] text-slate-500">
            {widget.data?.updatedAt
              ? t('home.widgets.detail.updatedAt', {
                  value: new Date(widget.data.updatedAt).toLocaleString(i18n.language),
                })
              : t('home.widgets.detail.noDataYet')}
          </p>
        </div>

        {statusError ? (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
            {statusError}
          </div>
        ) : null}

        {showData && widget.primitive === 'line_chart' ? (
          <div className="h-[360px] rounded-lg border border-slate-800/90 bg-slate-950/80 p-2">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={normalizePoints(payload)}
                margin={{ top: 10, right: 16, left: 2, bottom: 6 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis
                  dataKey="x"
                  tickFormatter={value =>
                    formatLineChartPointLabel(value, i18n.language, 'axis', widget.data?.updatedAt)
                  }
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  tickLine={false}
                  axisLine={{ stroke: '#334155' }}
                  minTickGap={24}
                />
                <YAxis
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  tickLine={false}
                  axisLine={{ stroke: '#334155' }}
                  width={42}
                />
                <Tooltip
                  formatter={(value: unknown) => [
                    formatTooltipValueLabel(value),
                    t('home.widgets.tooltip.valueLabel'),
                  ]}
                  labelFormatter={label =>
                    t('home.widgets.tooltip.xLabel', {
                      label: formatLineChartPointLabel(
                        label,
                        i18n.language,
                        'tooltip',
                        widget.data?.updatedAt
                      ),
                    })
                  }
                  contentStyle={{
                    backgroundColor: 'rgba(2,6,23,0.95)',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    color: '#e2e8f0',
                    fontSize: '12px',
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="y"
                  stroke="#38bdf8"
                  strokeWidth={2.5}
                  dot={false}
                  activeDot={{ r: 4 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : null}

        {showData && widget.primitive === 'bar_chart' ? (
          <div className="h-[360px] rounded-lg border border-slate-800/90 bg-slate-950/80 p-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={normalizeBars(payload)}
                margin={{ top: 10, right: 16, left: 2, bottom: 6 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis
                  dataKey="label"
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  tickLine={false}
                  axisLine={{ stroke: '#334155' }}
                  minTickGap={14}
                />
                <YAxis
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  tickLine={false}
                  axisLine={{ stroke: '#334155' }}
                  width={42}
                />
                <Tooltip
                  formatter={(value: unknown) => [
                    formatTooltipValueLabel(value),
                    t('home.widgets.tooltip.valueLabel'),
                  ]}
                  labelFormatter={label =>
                    t('home.widgets.tooltip.xLabel', { label: String(label) })
                  }
                  contentStyle={{
                    backgroundColor: 'rgba(2,6,23,0.95)',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    color: '#e2e8f0',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="value" fill="#22d3ee" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : null}

        {showData && widget.primitive === 'metric_tiles' ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {selectMetricTiles(normalizeTiles(payload), widget).map(tile => (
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

        {showData && widget.primitive === 'csv_preview'
          ? (() => {
              const csv = normalizeCsvTable(payload);
              if (!csv) {
                return (
                  <div className="text-sm text-slate-400">
                    {t('home.widgets.detail.noTableData')}
                  </div>
                );
              }
              const totalPages = Math.max(1, Math.ceil(csv.rows.length / csvPageSize));
              const safePage = Math.min(Math.max(csvPage, 0), totalPages - 1);
              const pageStart = safePage * csvPageSize;
              const pageRows = csv.rows.slice(pageStart, pageStart + csvPageSize);

              return (
                <div className="space-y-3">
                  <div className="overflow-auto rounded-lg border border-slate-800/90 bg-slate-950/80">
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
                        {pageRows.map((row, rowIndex) => (
                          <tr
                            key={`csv-row-${safePage}-${rowIndex}`}
                            className="border-t border-slate-800/80 text-slate-300"
                          >
                            {csv.columns.map((_, colIndex) => (
                              <td
                                key={`csv-cell-${safePage}-${rowIndex}-${colIndex}`}
                                className="px-2 py-1.5"
                              >
                                {row[colIndex] !== undefined ? String(row[colIndex]) : ''}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="text-xs text-slate-400">
                      {t('home.widgets.detail.pageOf', { page: safePage + 1, total: totalPages })}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={safePage === 0}
                        onClick={() => onCsvPageChange(safePage - 1)}
                        className="rounded-md border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-xs text-slate-200 disabled:opacity-40"
                      >
                        {t('home.widgets.detail.previous')}
                      </button>
                      <button
                        type="button"
                        disabled={safePage >= totalPages - 1}
                        onClick={() => onCsvPageChange(safePage + 1)}
                        className="rounded-md border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-xs text-slate-200 disabled:opacity-40"
                      >
                        {t('home.widgets.detail.next')}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()
          : null}

        {showData && widget.primitive === 'markdown_text'
          ? (() => {
              const markdown = normalizeMarkdownContent(payload);
              if (!markdown) {
                return (
                  <div className="text-sm text-slate-400">
                    {t('home.widgets.noMarkdownContent')}
                  </div>
                );
              }
              return (
                <div className="max-h-[420px] overflow-auto rounded-lg border border-slate-800/90 bg-slate-950/80 p-3">
                  <MarkdownRenderer content={markdown} className="text-sm text-slate-100" />
                </div>
              );
            })()
          : null}
      </div>
    </div>
  );
}

export function HomeAglitWidgetsRow({ scopeFilter }: { scopeFilter?: HomeWidgetsScopeFilter }) {
  const { t } = useTranslation();
  const { coolingActive } = useRendererCoolingMode(60_000);
  const scopeCacheKey = useMemo(() => getHomeWidgetScopeCacheKey(scopeFilter), [scopeFilter]);
  const cachedWidgets = useMemo(
    () => homeWidgetSnapshotCache.get(scopeCacheKey) ?? [],
    [scopeCacheKey]
  );

  const [widgets, setWidgets] = useState<HomeWidgetItem[]>(cachedWidgets);
  const [error, setError] = useState<string | null>(null);
  const [selectedWidgetIds, setSelectedWidgetIds] = useState<string[]>([]);
  const [hiddenWidgetIds, setHiddenWidgetIds] = useState<string[]>([]);
  const [expandedWidgetId, setExpandedWidgetId] = useState<string | null>(null);
  const [csvPage, setCsvPage] = useState(0);
  const widgetRefreshInFlightRef = useRef(false);
  const widgetsRowRef = useRef<HTMLDivElement | null>(null);
  const getWheelScrollDelta = useCallback((event: WheelEvent<HTMLDivElement>): number => {
    if (event.shiftKey) {
      return event.deltaY;
    }

    const absDeltaX = Math.abs(event.deltaX);
    const absDeltaY = Math.abs(event.deltaY);
    if (absDeltaX > 1.2 && absDeltaX >= absDeltaY * 1.2) {
      return event.deltaX;
    }
    return event.deltaY;
  }, []);
  const hasHorizontalWheelIntent = useCallback((event: WheelEvent<HTMLDivElement>): boolean => {
    const absDeltaX = Math.abs(event.deltaX);
    const absDeltaY = Math.abs(event.deltaY);

    return event.shiftKey || absDeltaX > 1.2 || (absDeltaY > 0 && absDeltaY >= absDeltaX / 1.2);
  }, []);

  const handleHorizontalWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>, rowRef: RefObject<HTMLDivElement | null>) => {
      const container = rowRef.current;
      if (!container) {
        return;
      }

      const maxScrollLeft = container.scrollWidth - container.clientWidth;
      if (maxScrollLeft <= 0) {
        return;
      }

      const hasHorizontalIntent = hasHorizontalWheelIntent(event);
      if (!hasHorizontalIntent) {
        return;
      }

      const scrollDelta = getWheelScrollDelta(event);
      if (scrollDelta === 0) {
        return;
      }

      const normalizedDelta =
        event.deltaMode === 1
          ? scrollDelta * 40
          : event.deltaMode === 2
            ? scrollDelta * 400
            : scrollDelta;
      if (normalizedDelta === 0) {
        return;
      }

      const nextScrollLeft = container.scrollLeft + normalizedDelta;
      container.scrollLeft = Math.min(Math.max(nextScrollLeft, 0), maxScrollLeft);
      event.preventDefault();
      event.stopPropagation();
    },
    [getWheelScrollDelta, hasHorizontalWheelIntent]
  );
  const attachNativeHorizontalWheel = useCallback(() => {
    const container = widgetsRowRef.current;
    if (!container) {
      return undefined;
    }

    const listener = (event: globalThis.WheelEvent) => {
      handleHorizontalWheel(event as unknown as WheelEvent<HTMLDivElement>, {
        current: container,
      });
    };

    container.addEventListener('wheel', listener, { passive: false });
    return () => {
      container.removeEventListener('wheel', listener);
    };
  }, [handleHorizontalWheel]);

  const loadWidgets = useCallback(
    async (options?: { silent?: boolean }) => {
      if (widgetRefreshInFlightRef.current) {
        return;
      }
      widgetRefreshInFlightRef.current = true;
      const silent = options?.silent === true;
      if (!silent) {
        setError(null);
      }
      try {
        const searchParams = new URLSearchParams();
        const scopedWorkspaceId =
          scopeFilter?.kind === 'reference' && typeof scopeFilter.scopeId === 'string'
            ? scopeFilter.scopeId.trim()
            : '';
        if (scopedWorkspaceId) {
          searchParams.set('workspaceId', scopedWorkspaceId);
        }
        const requestPath = buildWorkspaceHomeWidgetsPath(
          Object.fromEntries(searchParams.entries()) as Record<string, string>
        );
        const response = shouldUseLocalVanityDirectHomeWidgetsFetch()
          ? await fetch(getDesktopLocalPackageResourceUrl(requestPath), {
              method: 'GET',
              credentials: 'include',
              headers: { Accept: 'application/json' },
            }).then(async result => {
              if (!result.ok) {
                throw new Error(t('home.widgets.loadError'));
              }
              return (await result.json()) as HomeWidgetsResponse;
            })
          : await typedApi.call<HomeWidgetsResponse>({
              method: 'GET',
              path: requestPath,
            });
        if (!response?.success) {
          throw new Error(t('home.widgets.loadError'));
        }
        const nextWidgets = Array.isArray(response.widgets)
          ? response.widgets.map(widget =>
              normalizeWidgetAssetUrls(widget, scopedWorkspaceId ? scopedWorkspaceId : null)
            )
          : [];
        homeWidgetSnapshotCache.set(scopeCacheKey, nextWidgets);
        setWidgets(nextWidgets);
        setError(null);
      } catch (loadError) {
        if (!silent) {
          setError(loadError instanceof Error ? loadError.message : t('home.widgets.loadError'));
        }
      } finally {
        widgetRefreshInFlightRef.current = false;
      }
    },
    [scopeCacheKey, scopeFilter?.kind, scopeFilter?.scopeId, t]
  );

  useEffect(() => {
    const cached = homeWidgetSnapshotCache.get(scopeCacheKey) ?? [];
    setWidgets(cached);
    setError(null);
  }, [scopeCacheKey]);

  useEffect(() => {
    let refreshTimer: number | null = null;
    let cancelled = false;
    let pendingResumeRefresh: ReturnType<typeof scheduleForegroundResume> | null = null;
    const activeIntervalMs = coolingActive ? 20_000 : 8_000;
    const idleIntervalMs = 60_000;

    const scheduleNextRefresh = () => {
      if (cancelled) {
        return;
      }
      const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      refreshTimer = window.setTimeout(
        () => {
          void loadWidgets({ silent: true }).finally(() => {
            scheduleNextRefresh();
          });
        },
        isHidden || coolingActive ? idleIntervalMs : activeIntervalMs
      );
    };

    const handleFocusRefresh = () => {
      pendingResumeRefresh?.cancel();
      pendingResumeRefresh = scheduleForegroundResume(() => {
        void loadWidgets({ silent: true });
      });
    };

    const handleVisibilityRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        pendingResumeRefresh?.cancel();
        pendingResumeRefresh = scheduleForegroundResume(() => {
          void loadWidgets({ silent: true });
        });
      }
    };

    void loadWidgets();
    scheduleNextRefresh();
    if (!isElectronDesktopShell()) {
      window.addEventListener('focus', handleFocusRefresh);
    }
    if (typeof document !== 'undefined' && !isElectronDesktopShell()) {
      document.addEventListener('visibilitychange', handleVisibilityRefresh);
    }

    return () => {
      cancelled = true;
      pendingResumeRefresh?.cancel();
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      if (!isElectronDesktopShell()) {
        window.removeEventListener('focus', handleFocusRefresh);
      }
      if (typeof document !== 'undefined' && !isElectronDesktopShell()) {
        document.removeEventListener('visibilitychange', handleVisibilityRefresh);
      }
    };
  }, [coolingActive, loadWidgets]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('home:hidden-widget-ids');
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return;
      }
      setHiddenWidgetIds(parsed.filter((entry): entry is string => typeof entry === 'string'));
    } catch {
      // Ignore malformed local storage.
    }
  }, []);

  const visibleWidgets = useMemo(() => {
    return widgets
      .filter(widget => !hiddenWidgetIds.includes(widget.id))
      .filter(widget => widgetMatchesScope(widget, scopeFilter))
      .filter(widget => widget.enabled !== false)
      .sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
  }, [hiddenWidgetIds, scopeFilter, widgets]);

  useEffect(() => {
    const detach = attachNativeHorizontalWheel();
    return detach;
  }, [attachNativeHorizontalWheel, visibleWidgets.length]);

  const expandedWidget = useMemo(
    () => visibleWidgets.find(widget => widget.id === expandedWidgetId) ?? null,
    [expandedWidgetId, visibleWidgets]
  );

  const toggleWidgetSelection = useCallback((widgetId: string) => {
    setSelectedWidgetIds(current =>
      current.includes(widgetId) ? current.filter(id => id !== widgetId) : [...current, widgetId]
    );
  }, []);

  const deleteSelectedWidgets = useCallback(() => {
    setHiddenWidgetIds(current => {
      const next = Array.from(new Set([...current, ...selectedWidgetIds]));
      try {
        window.localStorage.setItem('home:hidden-widget-ids', JSON.stringify(next));
      } catch {
        // Ignore local storage write failures.
      }
      return next;
    });
    setSelectedWidgetIds([]);
  }, [selectedWidgetIds]);

  useEffect(() => {
    setCsvPage(0);
  }, [expandedWidgetId]);

  if (error && visibleWidgets.length === 0) {
    return (
      <section className="mb-4 sm:mb-5">
        <div className="text-xs text-rose-300 line-clamp-2">{error}</div>
      </section>
    );
  }

  if (visibleWidgets.length === 0) {
    return null;
  }

  return (
    <section className="mb-4 sm:mb-5">
      <div className="mb-3 flex items-center gap-2">
        <ChartColumn className="h-3.5 w-3.5 text-sky-400 sm:h-4 sm:w-4" />
        <div>
          <h2 className="dashboard-title text-base font-semibold text-slate-50 sm:text-lg">
            {t('home.widgets.title')}
          </h2>
          <p className="text-xs text-slate-400">{t('home.widgets.subtitle')}</p>
        </div>
      </div>

      <div
        ref={widgetsRowRef}
        className="flex flex-nowrap gap-2 overflow-x-auto overflow-y-hidden overscroll-contain px-1 pb-1"
        data-home-scroll-row="widgets"
      >
        {visibleWidgets.map(widget => (
          <article
            key={widget.id}
            onClick={() => setExpandedWidgetId(widget.id)}
            className={`relative w-[17rem] shrink-0 cursor-pointer rounded-xl border bg-slate-950/70 p-2 transition ${
              selectedWidgetIds.includes(widget.id)
                ? 'border-sky-400/70 hover:border-sky-300/70'
                : 'border-sky-400/25 hover:border-sky-400/45'
            }`}
          >
            <button
              type="button"
              onClick={event => {
                event.stopPropagation();
                toggleWidgetSelection(widget.id);
              }}
              className={`absolute right-2 top-2 z-10 inline-flex h-[18px] w-[18px] items-center justify-center rounded border text-[10px] font-bold ${
                selectedWidgetIds.includes(widget.id)
                  ? 'border-sky-400 bg-sky-500/30 text-sky-100'
                  : 'border-sky-400/70 bg-slate-900/80 text-slate-300'
              }`}
              aria-label={
                selectedWidgetIds.includes(widget.id)
                  ? t('home.widgets.aria.deselectWidget')
                  : t('home.widgets.aria.selectWidget')
              }
            >
              {selectedWidgetIds.includes(widget.id) ? '✓' : ''}
            </button>

            <div className="mb-2 min-w-0">
              <div className="flex items-center gap-1.5">
                {widget.iconUrl ? (
                  <SecureImage
                    src={widget.iconUrl}
                    alt={`${widget.name} icon`}
                    className="h-4 w-4 shrink-0 rounded-[4px] border border-slate-700/80 object-cover"
                  />
                ) : (
                  <span className="h-4 w-4 shrink-0 rounded-[4px] border border-slate-700/70 bg-slate-900/80" />
                )}
                <h3 className="truncate text-xs font-semibold text-slate-100">{widget.name}</h3>
              </div>
              {widget.description ? (
                <p className="mt-1 text-[11px] text-slate-400 line-clamp-1">{widget.description}</p>
              ) : null}
            </div>

            <WidgetCardContent widget={widget} />

            {hasLinkWidgetTag(widget) && Array.isArray(widget.media) && widget.media.length > 0 ? (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {widget.media.slice(0, 3).map(media => {
                  return (
                    <button
                      key={`${widget.id}:${media.id}`}
                      type="button"
                      onClick={event => {
                        event.stopPropagation();
                        window.open(media.url, '_blank', 'noopener,noreferrer');
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700/70 bg-slate-900/80 px-2 py-1 text-[10px] text-slate-300 hover:border-slate-600/80 hover:text-slate-100"
                      title={media.label || media.description || media.url}
                    >
                      {media.thumbnailUrl ? (
                        <SecureImage
                          src={media.thumbnailUrl}
                          alt={media.label || media.description || 'Media thumbnail'}
                          className="h-3 w-3 shrink-0 rounded-[3px] object-cover"
                        />
                      ) : (
                        <Link2 className="h-3 w-3" />
                      )}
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

      {selectedWidgetIds.length > 0 ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40">
          <div className="pointer-events-auto border-t border-slate-700/70 bg-black/60 px-3 py-3 shadow-2xl backdrop-blur-md sm:px-5">
            <div className="mx-auto w-full max-w-4xl">
              <button
                type="button"
                onClick={deleteSelectedWidgets}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-rose-400/40 bg-rose-500/85 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-rose-900/30 hover:bg-rose-500"
              >
                {selectedWidgetIds.length === 1
                  ? t('home.widgets.delete.single')
                  : t('home.widgets.delete.multiple', { count: selectedWidgetIds.length })}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {expandedWidget ? (
        <WidgetDetailDialog
          widget={expandedWidget}
          csvPage={csvPage}
          onCsvPageChange={setCsvPage}
          onClose={() => setExpandedWidgetId(null)}
        />
      ) : null}
    </section>
  );
}
