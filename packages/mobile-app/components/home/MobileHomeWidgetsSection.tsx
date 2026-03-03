import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Circle, Path, Rect, Text as SvgText } from 'react-native-svg';

import { BarChart3, Link2, X } from 'lucide-react-native';

import { MobileMarkdownRenderer } from './MobileMarkdownRenderer';

type WidgetDataDocument = {
  schemaVersion: string;
  widgetId: string;
  updatedAt: string;
  status: 'ok' | 'stale' | 'error' | 'loading';
  payload?: unknown;
  error?: string;
};

export type MobileHomeWidgetItem = {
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

type MetricTile = { label: string; value: string | number; delta?: string; unit?: string };
type Point = { x: string; y: number };

type MobileHomeWidgetsSectionProps = {
  widgets: MobileHomeWidgetItem[];
  isLoading: boolean;
  maxWidth: number;
  cardWidth: number;
  onOpenLink: (url: string) => void;
};

const SUPPORTED_MOBILE_PRIMITIVES = new Set<MobileHomeWidgetItem['primitive']>([
  'line_chart',
  'bar_chart',
  'metric_tiles',
  'csv_preview',
  'markdown_text',
]);

const metricLabelTagPrefix = 'metric_label:';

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
  payload: unknown,
  rowLimit = 3,
  columnLimit = 3
): { columns: string[]; rows: Array<Array<string | number>> } | null => {
  const record = asRecord(payload);
  const columns = Array.isArray(record?.columns)
    ? (record.columns as unknown[])
        .map(entry => (typeof entry === 'string' ? entry : ''))
        .filter(Boolean)
    : [];
  const rowsRaw = Array.isArray(record?.rows) ? (record.rows as unknown[]) : [];
  const rows = rowsRaw
    .slice(0, rowLimit)
    .map(row =>
      Array.isArray(row)
        ? row.slice(0, columnLimit).map(value => (value as string | number) ?? '')
        : []
    )
    .filter(row => row.length > 0);

  if (columns.length === 0 || rows.length === 0) {
    return null;
  }
  return { columns: columns.slice(0, columnLimit), rows };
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

const selectMetricTiles = (tiles: MetricTile[], widget: MobileHomeWidgetItem): MetricTile[] => {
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

const hasLinkWidgetTag = (widget: MobileHomeWidgetItem): boolean =>
  Array.isArray(widget.tags) &&
  widget.tags.some(
    tag => typeof tag === 'string' && ['links', 'link_widget'].includes(tag.trim().toLowerCase())
  );

const widgetHasRenderablePayload = (widget: MobileHomeWidgetItem, payload: unknown): boolean => {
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

const formatAxisNumber = (value: number): string => {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (abs >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`;
  }
  if (Number.isInteger(value)) {
    return String(value);
  }
  return value.toFixed(1);
};

const trimAxisLabel = (value: string, maxLength = 8): string => {
  const normalized = value.trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxLength - 1))}…`;
};

const formatXAxisLabel = (value: string): string => {
  const trimmed = value.trim();
  const syntheticWindow = trimmed.match(/^last_(\d+)([hd])_total$/i);
  if (syntheticWindow) {
    return `${syntheticWindow[1]}${syntheticWindow[2].toLowerCase()}`;
  }

  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    const date = new Date(parsed);
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }

  return trimAxisLabel(trimmed);
};

const uniqueSorted = (values: number[]): number[] => Array.from(new Set(values)).sort((a, b) => a - b);

function MiniLineChart({
  points,
  emptyLabel,
  height = 88,
}: {
  points: Point[];
  emptyLabel: string;
  height?: number;
}) {
  if (points.length === 0) {
    return <Text style={styles.emptyText}>{emptyLabel}</Text>;
  }

  const width = 220;
  const paddingLeft = 30;
  const paddingRight = 8;
  const paddingTop = 6;
  const paddingBottom = 18;
  const plotWidth = Math.max(40, width - paddingLeft - paddingRight);
  const plotHeight = Math.max(20, height - paddingTop - paddingBottom);
  const values = points.map(point => point.y);
  const minY = Math.min(...values);
  const maxY = Math.max(...values);
  const yRange = maxY - minY || Math.max(1, Math.abs(maxY));

  const toX = (index: number): number =>
    points.length === 1 ? paddingLeft + plotWidth / 2 : paddingLeft + (index / (points.length - 1)) * plotWidth;

  const toY = (value: number): number =>
    paddingTop + ((maxY - value) / (yRange || 1)) * plotHeight;

  const path = points
    .map((point, index) => {
      const x = toX(index);
      const y = toY(point.y);
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(' ');

  const yTickValues = [maxY, (maxY + minY) / 2, minY];
  const xTickIndices = uniqueSorted([0, Math.floor((points.length - 1) / 2), points.length - 1]).filter(
    index => index >= 0 && index < points.length
  );
  const xAxisY = paddingTop + plotHeight;

  return (
    <View style={styles.chartFrame}>
      <Svg
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
      >
        {yTickValues.map((tickValue, index) => {
          const y = toY(tickValue);
          return (
            <Path
              key={`line-grid-${index}`}
              d={`M ${paddingLeft} ${y.toFixed(2)} L ${width - paddingRight} ${y.toFixed(2)}`}
              stroke="rgba(30,41,59,0.9)"
              strokeWidth={1}
            />
          );
        })}

        <Path
          d={`M ${paddingLeft} ${paddingTop} L ${paddingLeft} ${xAxisY}`}
          stroke="rgba(51,65,85,0.95)"
          strokeWidth={1}
        />
        <Path
          d={`M ${paddingLeft} ${xAxisY} L ${width - paddingRight} ${xAxisY}`}
          stroke="rgba(51,65,85,0.95)"
          strokeWidth={1}
        />

        <Path d={path} fill="none" stroke="#38bdf8" strokeWidth={2.4} />
        {points.map((point, index) => {
          const x = toX(index);
          const y = toY(point.y);
          return <Circle key={`${point.x}-${index}`} cx={x} cy={y} r={2.8} fill="#38bdf8" />;
        })}

        {yTickValues.map((tickValue, index) => {
          const y = toY(tickValue);
          return (
            <SvgText
              key={`line-y-label-${index}`}
              x={paddingLeft - 3}
              y={y + 3}
              fill="#94a3b8"
              fontSize={8}
              textAnchor="end"
            >
              {formatAxisNumber(tickValue)}
            </SvgText>
          );
        })}

        {xTickIndices.map(index => {
          const point = points[index];
          const x = toX(index);
          return (
            <SvgText
              key={`line-x-label-${index}`}
              x={x}
              y={height - 3}
              fill="#94a3b8"
              fontSize={8}
              textAnchor="middle"
            >
              {formatXAxisLabel(point.x)}
            </SvgText>
          );
        })}
      </Svg>
    </View>
  );
}

function MiniBarChart({
  bars,
  emptyLabel,
  height = 88,
}: {
  bars: Array<{ label: string; value: number }>;
  emptyLabel: string;
  height?: number;
}) {
  if (bars.length === 0) {
    return <Text style={styles.emptyText}>{emptyLabel}</Text>;
  }
  const sampled = bars.slice(-10);
  const maxValue = Math.max(...sampled.map(entry => entry.value), 1);
  const width = 220;
  const paddingLeft = 30;
  const paddingRight = 8;
  const paddingTop = 6;
  const paddingBottom = 18;
  const plotWidth = Math.max(40, width - paddingLeft - paddingRight);
  const plotHeight = Math.max(20, height - paddingTop - paddingBottom);
  const gap = sampled.length > 1 ? 2 : 0;
  const barWidth = Math.max(2, (plotWidth - gap * Math.max(0, sampled.length - 1)) / Math.max(1, sampled.length));
  const xAxisY = paddingTop + plotHeight;
  const yTickValues = [maxValue, maxValue / 2, 0];
  const xTickIndices = uniqueSorted([0, Math.floor((sampled.length - 1) / 2), sampled.length - 1]).filter(
    index => index >= 0 && index < sampled.length
  );

  return (
    <View style={styles.chartFrame}>
      <Svg
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
      >
        {yTickValues.map((tickValue, index) => {
          const y = paddingTop + ((maxValue - tickValue) / Math.max(1, maxValue)) * plotHeight;
          return (
            <Path
              key={`bar-grid-${index}`}
              d={`M ${paddingLeft} ${y.toFixed(2)} L ${width - paddingRight} ${y.toFixed(2)}`}
              stroke="rgba(30,41,59,0.9)"
              strokeWidth={1}
            />
          );
        })}

        <Path
          d={`M ${paddingLeft} ${paddingTop} L ${paddingLeft} ${xAxisY}`}
          stroke="rgba(51,65,85,0.95)"
          strokeWidth={1}
        />
        <Path
          d={`M ${paddingLeft} ${xAxisY} L ${width - paddingRight} ${xAxisY}`}
          stroke="rgba(51,65,85,0.95)"
          strokeWidth={1}
        />

        {sampled.map((bar, index) => {
          const normalized = Math.max(0, bar.value / Math.max(1, maxValue));
          const barHeight = Math.max(1.5, normalized * plotHeight);
          const x = paddingLeft + index * (barWidth + gap);
          const y = xAxisY - barHeight;
          return (
            <Rect
              key={`${bar.label}-${index}`}
              x={x}
              y={y}
              width={barWidth}
              height={barHeight}
              rx={2}
              fill="rgba(34,211,238,0.88)"
            />
          );
        })}

        {yTickValues.map((tickValue, index) => {
          const y = paddingTop + ((maxValue - tickValue) / Math.max(1, maxValue)) * plotHeight;
          return (
            <SvgText
              key={`bar-y-label-${index}`}
              x={paddingLeft - 3}
              y={y + 3}
              fill="#94a3b8"
              fontSize={8}
              textAnchor="end"
            >
              {formatAxisNumber(tickValue)}
            </SvgText>
          );
        })}

        {xTickIndices.map(index => {
          const x = paddingLeft + index * (barWidth + gap) + barWidth / 2;
          const label = trimAxisLabel(sampled[index]?.label ?? '', 8);
          return (
            <SvgText
              key={`bar-x-label-${index}`}
              x={x}
              y={height - 3}
              fill="#94a3b8"
              fontSize={8}
              textAnchor="middle"
            >
              {label}
            </SvgText>
          );
        })}
      </Svg>
    </View>
  );
}

type WidgetCardContentProps = {
  widget: MobileHomeWidgetItem;
  onOpenLink: (url: string) => void;
  expanded?: boolean;
};

function WidgetCardContent({ widget, onOpenLink, expanded = false }: WidgetCardContentProps) {
  const { t } = useTranslation();
  const statusError = widget.dataError || widget.data?.error;
  const payload = widget.data?.payload;
  const showData = !statusError || widgetHasRenderablePayload(widget, payload);
  const renderPreview = !expanded || showData;
  const noChartDataLabel = t('home.widgets.noChartData');
  const tiles =
    widget.primitive === 'metric_tiles' ? selectMetricTiles(normalizeTiles(payload), widget) : [];
  const csv =
    widget.primitive === 'csv_preview'
      ? normalizeCsvPreview(payload, expanded ? 48 : 3, expanded ? 10 : 3)
      : null;
  const bars =
    widget.primitive === 'bar_chart' ? normalizeBars(payload).slice(expanded ? -24 : -12) : [];
  const points =
    widget.primitive === 'line_chart' ? normalizePoints(payload).slice(expanded ? -72 : -24) : [];
  const markdown = widget.primitive === 'markdown_text' ? normalizeMarkdownContent(payload) : null;

  return (
    <>
      {expanded && statusError ? (
        <View style={styles.errorBanner}>
          <Text
            style={[styles.cardError, expanded && styles.cardErrorExpanded]}
            numberOfLines={expanded ? 8 : 3}
          >
            {statusError}
          </Text>
        </View>
      ) : null}

      {renderPreview
        ? widget.primitive === 'markdown_text'
          ? markdown ? (
              <View style={[styles.markdownCard, expanded && styles.markdownCardExpanded]}>
                <MobileMarkdownRenderer
                  content={markdown}
                  compact={!expanded}
                  maxBlocks={expanded ? 32 : 6}
                />
              </View>
            ) : (
              <Text style={styles.emptyText}>{t('home.widgets.noMarkdownContent')}</Text>
            )
          : widget.primitive === 'line_chart'
            ? (
                <MiniLineChart
                  points={points}
                  emptyLabel={noChartDataLabel}
                  height={expanded ? 320 : 88}
                />
              )
            : widget.primitive === 'bar_chart'
              ? (
                  <MiniBarChart
                    bars={bars}
                    emptyLabel={noChartDataLabel}
                    height={expanded ? 320 : 88}
                  />
                )
              : widget.primitive === 'metric_tiles'
                ? tiles.length > 0
                  ? (
                      <View style={styles.metricGrid}>
                        {tiles.slice(0, expanded ? 8 : 4).map(tile => (
                          <View
                            key={`${widget.id}:${tile.label}`}
                            style={[styles.metricTile, expanded && styles.metricTileExpanded]}
                          >
                            <Text
                              style={[styles.metricLabel, expanded && styles.metricLabelExpanded]}
                              numberOfLines={1}
                            >
                              {tile.label}
                            </Text>
                            <Text
                              style={[styles.metricValue, expanded && styles.metricValueExpanded]}
                              numberOfLines={1}
                            >
                              {tile.value}
                              {tile.unit ? ` ${tile.unit}` : ''}
                              {tile.delta ? ` ${tile.delta}` : ''}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )
                  : (
                      <Text style={styles.emptyText}>{t('home.widgets.noMetricData')}</Text>
                    )
                : csv
                  ? (
                      <View style={styles.csvTable}>
                        <View style={styles.csvHeadRow}>
                          {csv.columns.map(column => (
                            <Text
                              key={`${widget.id}:${column}`}
                              style={[styles.csvHeadCell, expanded && styles.csvHeadCellExpanded]}
                              numberOfLines={1}
                            >
                              {column}
                            </Text>
                          ))}
                        </View>
                        {csv.rows.map((row, rowIndex) => (
                          <View key={`${widget.id}:row:${rowIndex}`} style={styles.csvBodyRow}>
                            {row.map((cell, cellIndex) => (
                              <Text
                                key={`${widget.id}:cell:${rowIndex}:${cellIndex}`}
                                style={[styles.csvBodyCell, expanded && styles.csvBodyCellExpanded]}
                                numberOfLines={1}
                              >
                                {String(cell)}
                              </Text>
                            ))}
                          </View>
                        ))}
                      </View>
                    )
                  : (
                      <Text style={styles.emptyText}>{t('home.widgets.noTablePreview')}</Text>
                    )
        : null}

      {hasLinkWidgetTag(widget) && Array.isArray(widget.media) && widget.media.length > 0 ? (
        <View style={styles.linkRow}>
          {widget.media.slice(0, expanded ? 6 : 2).map(media => (
            <TouchableOpacity
              key={`${widget.id}:${media.id}`}
              style={styles.linkChip}
              onPress={event => {
                event.stopPropagation?.();
                if (typeof media.url === 'string' && media.url.trim().length > 0) {
                  onOpenLink(media.url);
                }
              }}
              activeOpacity={0.85}
            >
              <Link2 size={11} color="#cbd5e1" strokeWidth={2.1} />
              <Text
                style={[styles.linkChipText, expanded && styles.linkChipTextExpanded]}
                numberOfLines={1}
              >
                {media.label || t('home.widgets.mediaFallback')}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}
    </>
  );
}

export function MobileHomeWidgetsSection({
  widgets,
  isLoading,
  maxWidth,
  cardWidth,
  onOpenLink,
}: MobileHomeWidgetsSectionProps) {
  const { t, i18n } = useTranslation();
  const [expandedWidgetId, setExpandedWidgetId] = useState<string | null>(null);

  const supportedWidgets = useMemo(() => {
    return widgets
      .filter(widget => widget.enabled !== false)
      .filter(widget => SUPPORTED_MOBILE_PRIMITIVES.has(widget.primitive))
      .sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
  }, [widgets]);

  const expandedWidget = useMemo(
    () => supportedWidgets.find(widget => widget.id === expandedWidgetId) ?? null,
    [expandedWidgetId, supportedWidgets]
  );

  const closeExpandedWidget = useCallback(() => {
    setExpandedWidgetId(null);
  }, []);

  const widgetSubtitle = t('home.widgets.subtitle');

  if (isLoading && supportedWidgets.length === 0) {
    return null;
  }

  if (supportedWidgets.length === 0) {
    return null;
  }

  return (
    <View style={[styles.section, { maxWidth }]}>
      <View style={styles.sectionHeader}>
        <BarChart3 size={16} color="#38bdf8" strokeWidth={2.2} />
        <View>
          <Text style={styles.sectionTitle}>{t('home.widgets.title')}</Text>
          <Text style={styles.sectionSubtitle}>{widgetSubtitle}</Text>
        </View>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={supportedWidgets.length > 1}
        decelerationRate="fast"
        snapToAlignment="start"
        snapToInterval={cardWidth + 12}
        contentContainerStyle={styles.cardsScroller}
        style={styles.cardsScrollView}
      >
        <View style={styles.cardsRow}>
          {supportedWidgets.map(widget => {
            return (
              <TouchableOpacity
                key={widget.id}
                style={[styles.card, { width: cardWidth }]}
                activeOpacity={0.9}
                onPress={() => {
                  setExpandedWidgetId(widget.id);
                }}
              >
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle} numberOfLines={1}>
                    {widget.name}
                  </Text>
                  {widget.description ? (
                    <Text style={styles.cardDescription} numberOfLines={1}>
                      {widget.description}
                    </Text>
                  ) : null}
                </View>
                <WidgetCardContent widget={widget} onOpenLink={onOpenLink} />
              </TouchableOpacity>
            );
          })}
        </View>
      </ScrollView>

      <Modal
        visible={expandedWidget !== null}
        transparent
        animationType="fade"
        onRequestClose={closeExpandedWidget}
      >
        <View style={styles.modalOverlay}>
          <TouchableOpacity
            style={styles.modalBackdrop}
            activeOpacity={1}
            onPress={closeExpandedWidget}
          />
          {expandedWidget ? (
            <View
              style={[styles.modalCard, { maxWidth: Math.max(maxWidth, cardWidth), height: '82%' }]}
            >
              <View style={styles.modalHeader}>
                <View style={styles.modalTitleBlock}>
                  <Text style={styles.modalTitle}>{expandedWidget.name}</Text>
                  {expandedWidget.description ? (
                    <Text style={styles.modalDescription} numberOfLines={1}>
                      {expandedWidget.description}
                    </Text>
                  ) : null}
                  <Text style={styles.modalMeta}>
                    {expandedWidget.data?.updatedAt
                      ? t('home.widgets.detail.updatedAt', {
                          value: new Date(expandedWidget.data.updatedAt).toLocaleString(i18n.language),
                        })
                      : t('home.widgets.detail.noDataYet')}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.modalCloseButton}
                  onPress={closeExpandedWidget}
                  accessibilityRole="button"
                  accessibilityLabel={t('home.widgets.detail.closeAriaLabel')}
                  activeOpacity={0.85}
                >
                  <X size={16} color="#cbd5e1" strokeWidth={2.2} />
                </TouchableOpacity>
              </View>
              <ScrollView style={styles.modalBody} contentContainerStyle={styles.modalBodyContent}>
                <WidgetCardContent widget={expandedWidget} onOpenLink={onOpenLink} expanded />
              </ScrollView>
            </View>
          ) : null}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    width: '100%',
    marginBottom: 12,
    gap: 12,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  sectionTitle: {
    color: '#f8fafc',
    fontSize: 14,
    fontWeight: '600',
  },
  sectionSubtitle: {
    color: '#94a3b8',
    fontSize: 11,
    maxWidth: 280,
  },
  loadingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(3,13,27,0.95)',
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  loadingText: {
    color: '#94a3b8',
    fontSize: 12,
  },
  cardsScrollView: {
    marginHorizontal: -4,
  },
  cardsScroller: {
    paddingHorizontal: 4,
    gap: 12,
  },
  cardsRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 12,
  },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    backgroundColor: 'rgba(3,13,27,0.95)',
    padding: 10,
    gap: 8,
  },
  cardHeader: {
    gap: 2,
  },
  cardTitle: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '700',
  },
  cardDescription: {
    color: '#94a3b8',
    fontSize: 10,
    lineHeight: 14,
  },
  cardError: {
    color: '#fda4af',
    fontSize: 11,
  },
  cardErrorExpanded: {
    fontSize: 12,
    lineHeight: 18,
  },
  errorBanner: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(244,63,94,0.3)',
    backgroundColor: 'rgba(244,63,94,0.1)',
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  emptyText: {
    color: '#64748b',
    fontSize: 11,
  },
  chartFrame: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(51,65,85,0.9)',
    backgroundColor: 'rgba(2,6,23,0.8)',
    paddingVertical: 6,
    paddingHorizontal: 6,
  },
  markdownCard: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(51,65,85,0.9)',
    backgroundColor: 'rgba(2,6,23,0.8)',
    paddingVertical: 7,
    paddingHorizontal: 8,
    maxHeight: 130,
    overflow: 'hidden',
  },
  markdownCardExpanded: {
    maxHeight: undefined,
  },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  metricTile: {
    width: '48%',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(51,65,85,0.9)',
    backgroundColor: 'rgba(2,6,23,0.8)',
    paddingVertical: 6,
    paddingHorizontal: 7,
    gap: 2,
  },
  metricTileExpanded: {
    width: '31.8%',
    minWidth: 140,
  },
  metricLabel: {
    color: '#94a3b8',
    fontSize: 10,
  },
  metricLabelExpanded: {
    fontSize: 11,
  },
  metricValue: {
    color: '#e2e8f0',
    fontSize: 11,
    fontWeight: '600',
  },
  metricValueExpanded: {
    fontSize: 12,
  },
  csvTable: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(51,65,85,0.9)',
    backgroundColor: 'rgba(2,6,23,0.8)',
    overflow: 'hidden',
  },
  csvHeadRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(51,65,85,0.85)',
    backgroundColor: 'rgba(15,23,42,0.85)',
  },
  csvHeadCell: {
    flex: 1,
    color: '#cbd5e1',
    fontSize: 10,
    fontWeight: '600',
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  csvHeadCellExpanded: {
    fontSize: 11,
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  csvBodyRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(30,41,59,0.7)',
  },
  csvBodyCell: {
    flex: 1,
    color: '#94a3b8',
    fontSize: 10,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  csvBodyCellExpanded: {
    fontSize: 11,
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  linkRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  linkChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.9)',
    backgroundColor: 'rgba(15,23,42,0.9)',
    paddingVertical: 4,
    paddingHorizontal: 8,
    maxWidth: '100%',
  },
  linkChipText: {
    color: '#cbd5e1',
    fontSize: 10,
    fontWeight: '600',
    maxWidth: 120,
  },
  linkChipTextExpanded: {
    maxWidth: 220,
    fontSize: 11,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 24,
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(2,6,23,0.8)',
  },
  modalCard: {
    width: '100%',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.7)',
    backgroundColor: 'rgba(2,6,23,0.98)',
    padding: 14,
    gap: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  modalTitleBlock: {
    flex: 1,
    gap: 4,
  },
  modalTitle: {
    color: '#f8fafc',
    fontSize: 15,
    fontWeight: '700',
  },
  modalDescription: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 18,
  },
  modalMeta: {
    color: '#64748b',
    fontSize: 11,
  },
  modalCloseButton: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.9)',
    backgroundColor: 'rgba(15,23,42,0.9)',
    paddingVertical: 5,
    paddingHorizontal: 5,
  },
  modalBody: {
    flex: 1,
  },
  modalBodyContent: {
    gap: 10,
    paddingBottom: 4,
  },
});
