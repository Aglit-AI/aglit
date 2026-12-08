import type { OPERATIONAL_REASONS } from './notificationReasons';

export type OperationalNotice = {
  kind: typeof OPERATIONAL_REASONS[number];
  key: string;
  title: string;
  detail: string;
  href: string;
  action: string;
  deviceId: string;
  requestedAt?: string;
  open?: () => void;
};

type PipelineRun = {
  id: string;
  status: string;
  createdAt?: string;
  completedAt?: string;
  waitReason?: string;
  cancelRequestedAt?: string;
  nodes?: readonly { key: string }[];
  commands?: readonly { status: string; key: string; waitReason?: string; cancelRequestedAt?: string }[];
};

export type OperationalPipeline = {
  id: string;
  name: string;
  status: string;
  pendingSourceCommit?: string;
  preparationHold?: string;
  admissionHold?: string;
  waitReason?: string;
  updatedAt?: string;
  currentRun?: PipelineRun;
  currentRunUnavailable?: boolean;
};

type PipelineDestination = { href: string; open: () => void };
const isHold = (reason?: string) => /\b(hold|paused|blocked|manual approval|needs approval|gate)\b/i.test(reason ?? '');

export function pipelineNotices(
  pipelines: readonly OperationalPipeline[], deviceId: string,
  destination: (pipelineId: string, runId?: string, step?: string) => PipelineDestination,
): OperationalNotice[] {
  return pipelines.flatMap((pipeline): OperationalNotice[] => {
    const run = pipeline.currentRunUnavailable || pipeline.admissionHold ? undefined : pipeline.currentRun;
    const heldCommand = run?.commands?.find(command => command.status === 'blocked'
      || (command.status === 'queued' && isHold(command.waitReason)));
    const waiting = !run?.cancelRequestedAt && (run?.status === 'blocked'
      || ((run?.status === 'waiting' || run?.status === 'running') && (heldCommand || isHold(run.waitReason))));
    const admissionReason = pipeline.preparationHold || pipeline.admissionHold || pipeline.waitReason;
    const admissionHeld = pipeline.status === 'waiting' && pipeline.pendingSourceCommit
      && (pipeline.preparationHold || pipeline.admissionHold || isHold(admissionReason));
    const kind = waiting || admissionHeld ? 'pipeline_hold'
      : run?.status === 'failed' || run?.status === 'interrupted' ? 'pipeline_failed'
        : run?.status === 'cancelled' ? 'pipeline_cancelled' : undefined;
    if (!kind) return [];
    const failedCommand = run?.commands?.find(command => kind === 'pipeline_cancelled'
      ? Boolean(command.cancelRequestedAt) : ['failed', 'interrupted'].includes(command.status));
    const target = kind === 'pipeline_hold' && !waiting ? undefined : run;
    const step = (kind === 'pipeline_hold' ? heldCommand?.key : failedCommand?.key) ?? target?.nodes?.[0]?.key;
    const detail = kind === 'pipeline_hold' ? (waiting ? heldCommand?.waitReason || run?.waitReason : admissionReason)?.trim()
      || 'Open the pipeline to see what it is waiting for.'
      : kind === 'pipeline_failed' ? 'Open the run to check what failed before retrying.'
        : 'Open the run to check why it was cancelled and whether to run it again.';
    return [{ kind, key: JSON.stringify([kind, deviceId, pipeline.id, target?.id ?? pipeline.pendingSourceCommit]),
      title: pipeline.name, detail, ...destination(pipeline.id, target?.id, step),
      action: target && step ? 'Open pipeline run' : 'Open pipelines', deviceId,
      requestedAt: target?.completedAt ?? target?.createdAt ?? pipeline.updatedAt }];
  });
}

type HealthDevice = {
  device_id: string;
  name: string;
  availability: string;
  last_heartbeat?: string;
  metrics?: { memory_pressure_level?: string; memory_used_bytes?: number };
};

const OFFLINE_AFTER_MS = 5 * 60_000;

export function deviceNotices(
  devices: readonly HealthDevice[], now: number, destination: (deviceId: string) => string,
): OperationalNotice[] {
  return devices.flatMap((device): OperationalNotice[] => {
    const deviceId = device.device_id;
    const heartbeat = Date.parse(device.last_heartbeat ?? '');
    const pressure = device.metrics?.memory_pressure_level;
    const href = destination(deviceId);
    if (device.availability === 'offline' && now - heartbeat >= OFFLINE_AFTER_MS) {
      const kind = 'employee_unreachable';
      return [{ kind, key: JSON.stringify([kind, deviceId, device.last_heartbeat]), title: device.name,
        detail: 'This computer has been offline for at least five minutes. Check its power and network connection.',
        href, action: 'Open device', deviceId, requestedAt: device.last_heartbeat }];
    }
    if (device.availability === 'online' && (pressure === 'warn' || pressure === 'critical')) {
      const kind = 'host_memory_pressure';
      return [{ kind, key: JSON.stringify([kind, deviceId]), title: device.name,
        detail: pressure === 'critical' ? 'This computer is critically low on available memory. Close unused apps before starting more work.'
          : 'This computer is running low on available memory. Check what is running before starting more work.',
        href, action: 'Open device', deviceId }];
    }
    return [];
  });
}
