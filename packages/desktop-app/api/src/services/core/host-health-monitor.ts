import { createHash, randomUUID } from 'node:crypto';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { hostname } from 'node:os';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readInstalledEmployeeIdentity, assertInstalledEmployeeOwner } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { APP_SCHEME } from '@aglit-ai/runtime-api/node/conversations/app-scheme';
import { ComputerMetricsService } from './computer-metrics-service';
import type { FileStorageManager } from './file-storage-manager';
import { evaluateProviderDispatchResourcePressure } from '../chat/resource-pressure';
import { resolveLocalAttentionOwner } from '../remote/notification-session-scope';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';

const SAMPLE_MS = 30_000;
const SUSTAINED_MS = 2 * 60_000;
const RETRY_MS = 5 * 60_000;
const namespace = 'host-health-notices';
type Episode = { since: number; sampledAt: number; healthySince?: number; deliveredAt?: number; retryAt?: number };
const running = new WeakSet<FileStorageManager>();

/** Persisted hysteresis: a brief normal sample does not rearm a pressure notice. */
export function updateHostPressureEpisode(previous: Episode | null, pressured: boolean, now: number): Episode | null {
  if (!pressured) {
    if (!previous) return null;
    const continuous = now >= previous.sampledAt && now - previous.sampledAt <= 3 * SAMPLE_MS;
    if (!previous.deliveredAt && !continuous) return null;
    const healthySince = continuous ? previous.healthySince ?? now : now;
    return now - healthySince >= SUSTAINED_MS ? null : { ...previous, sampledAt: now, healthySince };
  }
  // Gaps in observation cannot establish sustained pressure. Preserve a delivered
  // episode across restart until two minutes of healthy samples establish recovery.
  if (!previous || (!previous.deliveredAt && (now < previous.sampledAt || now - previous.sampledAt > 3 * SAMPLE_MS)))
    return { since: now, sampledAt: now };
  return { ...previous, sampledAt: now, healthySince: undefined };
}

/** Runs only after the installed employee has been admitted by bootstrap. Never
 * changes admission policy or stops work; the existing resource guard owns that. */
export function startHostHealthMonitor(storage: FileStorageManager): void {
  if (running.has(storage)) return;
  running.add(storage);
  const leases = container.resolve(DurableTaskRuntimeStore);
  const leaseOwner = `host-health:${process.pid}:${randomUUID()}`;
  const schedule = () => { const timer = setTimeout(() => { void tick(); }, SAMPLE_MS); timer.unref?.(); };
  const tick = async () => {
    try {
      const deviceId = getLocalSessionDeviceId();
      const identity = readInstalledEmployeeIdentity(storage.userDataPath);
      if (!identity || !deviceId) return;
      assertInstalledEmployeeOwner(identity, deviceId, (await readRemoteDeviceIdentity(storage.userDataPath)).fingerprint);
      const ownerEmail = (await resolveLocalAttentionOwner(storage, deviceId))?.trim().toLowerCase();
      if (!ownerEmail) return;
      // Atomic durable election across overlapping API generations. This lease
      // only owns health sampling; it cannot claim or start task/provider work.
      if (!await leases.acquireLease('monitor:host-health', leaseOwner, 2 * SUSTAINED_MS)) return;
      const metrics = await container.resolve(ComputerMetricsService).getFreshMetrics();
      const now = Date.now();
      const age = now - Date.parse(metrics.capturedAt);
      if (!Number.isFinite(age) || age < 0 || age > SAMPLE_MS) return;
      const decision = evaluateProviderDispatchResourcePressure(metrics, 'warn');
      const key = createHash('sha256').update(JSON.stringify([deviceId, identity.employeeId, ownerEmail])).digest('hex');
      const previous = await storage.get<Episode>(namespace, key);
      const episode = updateHostPressureEpisode(previous, decision.pressured, now);
      if (!episode) { if (previous) await storage.put(namespace, key, null); return; }
      await storage.put(namespace, key, episode);
      if (!decision.pressured || episode.deliveredAt || now - episode.since < SUSTAINED_MS || (episode.retryAt ?? 0) > now) return;
      // Reserve the retry before any network work, so failures/restarts cannot
      // enqueue a push on every sample. A stable event ID identifies the episode.
      await storage.put(namespace, key, { ...episode, retryAt: now + RETRY_MS });
      if ((await resolveLocalAttentionOwner(storage, deviceId))?.trim().toLowerCase() !== ownerEmail) return;
      // Re-elect immediately before delivery if metrics/storage work outlived the lease.
      if (!await leases.acquireLease('monitor:host-health', leaseOwner, 2 * SUSTAINED_MS)) return;
      const title = `${hostname()} is under sustained resource pressure`;
      const body = `${decision.message?.replace(' before provider dispatch', '') ?? 'Memory or CPU pressure is high.'} Work may slow or pause. Open this computer to reduce concurrent work; existing work has not been stopped.`;
      const data = { employeeId: identity.employeeId, deviceId, eventId: `host-health:${key}:${episode.since}`,
        createdAt: new Date(episode.since).toISOString(), preferenceCategory: 'hostHealth' as const,
        urgent: true, deepLink: `${APP_SCHEME}://dashboard?${new URLSearchParams({ employeeId: identity.employeeId, deviceId })}` };
      const { PushNotificationService } = await import('../remote/push-notification-service');
      const push = container.resolve(PushNotificationService);
      const result = await push.sendToUser(null, { type: 'task_updated', title, body, actionable: false, data },
        { type: 'task_updated', title, body, ...data }, { recipientEmails: [ownerEmail] });
      if (push.wasDeliveredInApp(result) || result.some(item => item.success))
        await storage.put(namespace, key, { ...episode, deliveredAt: Date.now() });
    } catch (error) {
      console.warn('[HostHealth] Pressure notification check failed:', error instanceof Error ? error.message : 'unavailable');
    } finally { schedule(); }
  };
  schedule();
}
