import { type ReactNode, memo } from 'react';

import { Activity, Cpu, HardDrive, MemoryStick, Network } from 'lucide-react';

import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { type ToolResponseProps, extractTypedOutput } from '../../shared';

interface ResourceMetrics {
  cpuPercent?: number;
  cpuCoreCount?: number;
  saturatedCpuCoreCount?: number;
  memoryUsedBytes?: number;
  memoryTotalBytes?: number;
  memoryPercent?: number;
  diskUsedBytes?: number;
  diskTotalBytes?: number;
  diskPercent?: number;
  processCount?: number;
  socketsOpen?: number;
  socketsMax?: number;
  socketsPercent?: number;
  proxySocketsOpen?: number;
  proxySocketsMax?: number;
}

interface ComputerMetricsOutput {
  capturedAt?: string;
  system?: ResourceMetrics;
  aglit?: ResourceMetrics;
}

const readPercent = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;

const formatPercent = (value: number | null) =>
  value === null ? '—' : `${value < 10 ? value.toFixed(1) : Math.round(value)}%`;

const formatBytes = (value: unknown): string | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (value === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const unitIndex = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const amount = value / 1024 ** unitIndex;
  return `${amount >= 10 || unitIndex === 0 ? Math.round(amount) : amount.toFixed(1)} ${units[unitIndex]}`;
};

const getBarTone = (percent: number | null) => {
  if (percent === null) return 'bg-muted-foreground/25';
  if (percent >= 90) return 'bg-rose-500';
  if (percent >= 75) return 'bg-amber-500';
  return 'bg-emerald-500';
};

const Metric = ({
  icon,
  label,
  percent,
  detail,
}: {
  icon: ReactNode;
  label: string;
  percent: number | null;
  detail?: string | null;
}) => (
  <div className="min-w-0 rounded-md border border-border/60 bg-muted/20 px-2 py-1.5">
    <div className="flex items-center gap-1 text-[10px] text-muted-foreground [&>svg]:h-3 [&>svg]:w-3">
      {icon}
      <span>{label}</span>
    </div>
    <div className="mt-0.5 flex items-baseline justify-between gap-1">
      <span className="text-sm font-semibold tabular-nums text-foreground">
        {formatPercent(percent)}
      </span>
      {detail ? <span className="truncate text-[9px] text-muted-foreground">{detail}</span> : null}
    </div>
    <div
      aria-label={`${label} usage`}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={percent ?? undefined}
      className="mt-1 h-1 overflow-hidden rounded-full bg-muted"
      role="meter"
    >
      <div
        className={`h-full rounded-full transition-[width] ${getBarTone(percent)}`}
        style={{ width: `${percent ?? 0}%` }}
      />
    </div>
  </div>
);

export const ComputerMetricsResponse = memo(({ result, isError, _meta }: ToolResponseProps) => {
  const output = extractTypedOutput<ComputerMetricsOutput>(result, _meta);
  const system = output?.system;
  const aglit = output?.aglit;
  const cpuPercent = readPercent(system?.cpuPercent);
  const memoryPercent = readPercent(system?.memoryPercent);
  const diskPercent = readPercent(system?.diskPercent);
  const socketsPercent = readPercent(aglit?.socketsPercent);
  const hasMetrics = [system, aglit].some(
    metrics =>
      metrics &&
      Object.values(metrics).some(value => typeof value === 'number' && Number.isFinite(value))
  );
  const underPressure = [cpuPercent, memoryPercent, diskPercent, socketsPercent].some(
    value => value !== null && value >= 90
  );
  const aglitCpu = readPercent(aglit?.cpuPercent);
  const aglitMemory = formatBytes(aglit?.memoryUsedBytes);
  const aglitDetails = [
    aglitCpu === null ? null : `${formatPercent(aglitCpu)} CPU`,
    aglitMemory ? `${aglitMemory} memory` : null,
    typeof aglit?.processCount === 'number'
      ? `${aglit.processCount} process${aglit.processCount === 1 ? '' : 'es'}`
      : null,
  ].filter((value): value is string => Boolean(value));

  return (
    <div className="min-w-[17rem] text-foreground">
      <ToolPreviewHeader
        icon={<Activity />}
        title={isError ? 'Computer metrics unavailable' : 'Computer metrics'}
        tone={isError ? 'error' : underPressure ? 'warning' : 'success'}
      />
      {hasMetrics && !isError ? (
        <>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <Metric
              detail={
                typeof system?.cpuCoreCount === 'number' ? `${system.cpuCoreCount} cores` : null
              }
              icon={<Cpu />}
              label="CPU"
              percent={cpuPercent}
            />
            <Metric
              detail={
                formatBytes(system?.memoryUsedBytes) ??
                (formatBytes(system?.memoryTotalBytes)
                  ? `${formatBytes(system?.memoryTotalBytes)} total`
                  : null)
              }
              icon={<MemoryStick />}
              label="Memory"
              percent={memoryPercent}
            />
            <Metric
              detail={formatBytes(system?.diskUsedBytes)}
              icon={<HardDrive />}
              label="Disk"
              percent={diskPercent}
            />
            <Metric
              detail={
                typeof aglit?.socketsOpen === 'number' && typeof aglit?.socketsMax === 'number'
                  ? `${aglit.socketsOpen}/${aglit.socketsMax}`
                  : typeof aglit?.proxySocketsOpen === 'number' &&
                      typeof aglit?.proxySocketsMax === 'number'
                    ? `proxy ${aglit.proxySocketsOpen}/${aglit.proxySocketsMax}`
                    : null
              }
              icon={<Network />}
              label="Sockets"
              percent={socketsPercent}
            />
          </div>
          {aglitDetails.length > 0 ? (
            <div className="mt-1.5 truncate text-[10px] text-muted-foreground">
              <span className="font-medium text-foreground/80">Aglit</span>
              {' · '}
              {aglitDetails.join(' · ')}
            </div>
          ) : null}
        </>
      ) : (
        <div className="mt-1 text-[10px] text-muted-foreground">
          {isError ? 'The resource snapshot could not be captured.' : 'No metrics were returned.'}
        </div>
      )}
    </div>
  );
});
ComputerMetricsResponse.displayName = 'ComputerMetricsResponse';
