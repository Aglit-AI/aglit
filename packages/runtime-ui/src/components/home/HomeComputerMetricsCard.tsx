import { useRendererCoolingMode } from '@/hooks/useRendererCoolingMode';
import { executeTool } from '@/hooks/useToolsAPI';
import { useTypedTranslation } from '@/i18n';

import React from 'react';

import type { ComputerMetricsToolResult } from '@aglit-ai/types';
import { Cpu, HardDrive, Network, Server } from 'lucide-react';

const formatPercent = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}%` : '--';

const formatBytes = (value: number | null | undefined): string => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return '--';
  }
  if (value === 0) {
    return '0 B';
  }

  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${size.toFixed(digits)} ${units[unitIndex]}`;
};

const formatCount = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value)
    ? String(Math.max(0, Math.round(value)))
    : '--';

type MetricCardProps = {
  title: string;
  totalValue: string;
  aglitValue: string;
  icon: React.ComponentType<{ className?: string }>;
  totalLabel: string;
  aglitLabel: string;
};

const MetricCard = ({
  title,
  totalValue,
  aglitValue,
  icon: Icon,
  totalLabel,
  aglitLabel,
}: MetricCardProps) => (
  <article className="rounded-xl border border-slate-800/80 bg-slate-950/75 px-3 py-3">
    <div className="flex items-center gap-2">
      <Icon className="h-3.5 w-3.5 text-sky-300" />
      <h3 className="text-xs font-semibold text-slate-100">{title}</h3>
    </div>
    <div className="mt-2 space-y-1">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-slate-500">{totalLabel}</span>
        <span className="font-medium text-slate-200">{totalValue}</span>
      </div>
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-slate-500">{aglitLabel}</span>
        <span className="font-medium text-sky-200">{aglitValue}</span>
      </div>
    </div>
  </article>
);

export function HomeComputerMetricsCard() {
  return <ComputerMetricsCards />;
}

type ComputerMetricsCardsProps = {
  containerClassName?: string;
};

export function ComputerMetricsCards({ containerClassName = 'mb-8' }: ComputerMetricsCardsProps) {
  const { t } = useTypedTranslation();
  const { coolingActive } = useRendererCoolingMode(60_000);
  const [metrics, setMetrics] = React.useState<ComputerMetricsToolResult | null>(null);

  React.useEffect(() => {
    let cancelled = false;

    const fetchComputerMetrics = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      try {
        const response = await executeTool({
          toolName: 'p1_system',
          args: { action: 'computer_metrics' } as any,
          x_aglit_ai_tool_reason: 'Fetch home computer metrics card snapshot from Console',
        });

        if (!cancelled && response.success && response.data) {
          setMetrics(response.data as ComputerMetricsToolResult);
        }
      } catch {
        // Ignore transient failures; card keeps the last successful snapshot.
      }
    };

    void fetchComputerMetrics();
    const interval = window.setInterval(
      () => {
        void fetchComputerMetrics();
      },
      coolingActive ? 60_000 : 12_000
    );

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [coolingActive]);

  const memoryTotal =
    typeof metrics?.system.memoryUsedBytes === 'number' &&
    typeof metrics?.system.memoryTotalBytes === 'number'
      ? `${formatBytes(metrics.system.memoryUsedBytes)} / ${formatBytes(metrics.system.memoryTotalBytes)}`
      : '--';

  const diskTotal =
    typeof metrics?.system.diskUsedBytes === 'number' &&
    typeof metrics?.system.diskTotalBytes === 'number'
      ? `${formatBytes(metrics.system.diskUsedBytes)} / ${formatBytes(metrics.system.diskTotalBytes)}`
      : '--';

  return (
    <section className={containerClassName}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-50">
            {t('home.computerMetrics.title')}
          </h2>
          <p className="text-xs text-slate-400">{t('home.computerMetrics.subtitle')}</p>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <MetricCard
          title={t('home.computerMetrics.cpuUtilization')}
          icon={Cpu}
          totalValue={formatPercent(metrics?.system.cpuPercent)}
          aglitValue={formatPercent(metrics?.aglit.cpuPercent)}
          totalLabel={t('home.computerMetrics.total')}
          aglitLabel={t('home.computerMetrics.aglit')}
        />
        <MetricCard
          title={t('home.computerMetrics.memory')}
          icon={Server}
          totalValue={memoryTotal}
          aglitValue={formatBytes(metrics?.aglit.memoryUsedBytes)}
          totalLabel={t('home.computerMetrics.total')}
          aglitLabel={t('home.computerMetrics.aglit')}
        />
        <MetricCard
          title={t('home.computerMetrics.diskUsage')}
          icon={HardDrive}
          totalValue={diskTotal}
          aglitValue={formatBytes(metrics?.aglit.diskUsedBytes)}
          totalLabel={t('home.computerMetrics.total')}
          aglitLabel={t('home.computerMetrics.aglit')}
        />
        <MetricCard
          title={t('home.computerMetrics.sockets')}
          icon={Network}
          totalValue={
            typeof metrics?.aglit.socketsOpen === 'number' &&
            typeof metrics?.aglit.socketsMax === 'number'
              ? `${formatCount(metrics.aglit.socketsOpen)} / ${formatCount(metrics.aglit.socketsMax)}`
              : '--'
          }
          aglitValue={
            typeof metrics?.aglit.proxySocketsOpen === 'number' &&
            typeof metrics?.aglit.proxySocketsMax === 'number'
              ? `${formatCount(metrics.aglit.proxySocketsOpen)} / ${formatCount(metrics.aglit.proxySocketsMax)}`
              : '--'
          }
          totalLabel={t('home.computerMetrics.socketsOpenMax')}
          aglitLabel={t('home.computerMetrics.socketsProxy')}
        />
      </div>
    </section>
  );
}
