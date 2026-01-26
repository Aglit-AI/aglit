import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';

import { ChevronDown, ChevronUp, RefreshCw, X } from 'lucide-react';

import { executeTool } from '../../../hooks/useToolsAPI';
import type { ToolOutput } from '../../../hooks/useToolsAPI';

// Extract the 'metrics' variant from the discriminated union
type P1SystemToolMetricsOutput = Extract<ToolOutput<'p1_tool'>, { action: 'metrics' }>;
type ToolMetricRow = NonNullable<P1SystemToolMetricsOutput['metrics']>[number];

type SortKey = 'volume' | 'errorCount' | 'p99LatencyMs';

interface ToolMetricsDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

const formatLatency = (ms: number): string => {
  if (!ms || ms <= 0) {
    return '—';
  }
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)}s`;
  }
  return `${Math.round(ms)}ms`;
};

const formatTimestamp = (timestamp: number | null): string => {
  if (!timestamp) {
    return '—';
  }
  try {
    return new Date(timestamp).toLocaleString();
  } catch {
    return '—';
  }
};

export function ToolMetricsDialog({ isOpen, onClose }: ToolMetricsDialogProps) {
  const { t } = useTypedTranslation();
  const [metrics, setMetrics] = useState<ToolMetricRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('volume');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');

  const loadMetrics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'metrics' as const },
        x_aglit_ai_tool_reason: 'UI: Load tool metrics',
      });
      const data = response.data as { metrics?: ToolMetricRow[] } | undefined;
      setMetrics(data?.metrics ?? []);
    } catch (loadError) {
      console.error('Failed to load tool metrics:', loadError);
      setError('Unable to load tool metrics right now.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    void loadMetrics();
  }, [isOpen, loadMetrics]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDirection(prev => (prev === 'desc' ? 'asc' : 'desc'));
      return;
    }
    setSortKey(key);
    setSortDirection('desc');
  };

  const sortedMetrics = useMemo(() => {
    const sorted = [...metrics];
    sorted.sort((a, b) => {
      const aValue = a[sortKey] ?? 0;
      const bValue = b[sortKey] ?? 0;
      if (sortDirection === 'desc') {
        return bValue - aValue;
      }
      return aValue - bValue;
    });
    return sorted;
  }, [metrics, sortDirection, sortKey]);

  const renderSortButton = (key: SortKey, label: string) => {
    const isActive = sortKey === key;
    const Icon = sortDirection === 'desc' ? ChevronDown : ChevronUp;
    return (
      <button
        type="button"
        onClick={() => handleSort(key)}
        className={`flex items-center gap-1 text-xs uppercase tracking-wide ${
          isActive ? 'text-slate-100' : 'text-slate-500'
        }`}
      >
        {label}
        {isActive && <Icon size={14} />}
      </button>
    );
  };

  if (!isOpen) {
    return null;
  }

  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4"
      onClick={onClose}
    >
      <div
        className="w-[900px] max-w-full rounded-2xl border border-slate-800 bg-slate-950/90 text-slate-100 shadow-2xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold">{t('toolManagement.metrics.title')}</h2>
            <p className="mt-1 text-sm text-slate-400">{t('toolManagement.metrics.description')}</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadMetrics()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-900"
              disabled={loading}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              {t('common.action.refresh')}
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-900 hover:text-slate-200"
              aria-label={t('common.action.close')}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="max-h-[70vh] overflow-hidden">
          <div className="overflow-auto">
            <table className="min-w-full divide-y divide-slate-800 text-sm">
              <thead className="bg-slate-950/70 text-left">
                <tr>
                  <th className="px-6 py-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
                    {t('toolManagement.metrics.tool')}
                  </th>
                  <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
                    {t('toolManagement.metrics.provider')}
                  </th>
                  <th className="px-4 py-3 text-right">
                    {renderSortButton('volume', t('toolManagement.metrics.volume'))}
                  </th>
                  <th className="px-4 py-3 text-right">
                    {renderSortButton('errorCount', t('toolManagement.metrics.errors'))}
                  </th>
                  <th className="px-4 py-3 text-right">
                    {renderSortButton('p99LatencyMs', t('toolManagement.metrics.p99Latency'))}
                  </th>
                  <th className="px-4 py-3 text-right">
                    <span className="text-xs uppercase tracking-wide text-slate-500">
                      {t('toolManagement.metrics.avg')}
                    </span>
                  </th>
                  <th className="px-4 py-3 text-xs uppercase tracking-wide text-slate-500">
                    {t('toolManagement.metrics.lastUsed')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/60">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-10 text-center text-slate-400">
                      <div className="inline-flex items-center gap-2">
                        <div className="h-4 w-4 animate-spin rounded-full border-2 border-slate-700 border-t-sky-400" />
                        {t('toolManagement.metrics.loading')}
                      </div>
                    </td>
                  </tr>
                ) : sortedMetrics.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-10 text-center text-slate-500">
                      {error || t('toolManagement.metrics.noExecutions')}
                    </td>
                  </tr>
                ) : (
                  sortedMetrics.map(metric => {
                    const volume = metric.volume ?? 0;
                    const errorCount = metric.errorCount ?? 0;
                    const providerLabel =
                      metric.providerName ||
                      metric.providerId ||
                      (metric.providerType ? metric.providerType.toUpperCase() : '');
                    const errorRate = volume > 0 ? (errorCount / volume) * 100 : 0;
                    return (
                      <tr key={metric.toolId} className="hover:bg-slate-900/40">
                        <td className="px-6 py-3">
                          <div className="font-medium text-slate-100">
                            {metric.displayName || metric.toolName || metric.toolId}
                          </div>
                          <div className="text-xs text-slate-500">{metric.toolId}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-slate-200">{providerLabel || '—'}</div>
                          <div className="text-xs text-slate-500 capitalize">
                            {metric.providerType || t('common.status.unknown')}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-100">
                          {volume.toLocaleString()}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-200">
                          <div>{errorCount.toLocaleString()}</div>
                          <div className="text-xs text-slate-500">
                            {volume > 0 ? `${errorRate.toFixed(1)}%` : '—'}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-medium text-slate-100">
                          {formatLatency(metric.p99LatencyMs ?? 0)}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-300">
                          {formatLatency(metric.avgLatencyMs ?? 0)}
                        </td>
                        <td className="px-4 py-3 text-slate-300">
                          {formatTimestamp(metric.lastInvocation ?? null)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
