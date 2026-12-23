import { createHash, randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import { APP_SCHEME } from '@aglit-ai/runtime-api/node/conversations/app-scheme';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readInstalledEmployeeIdentity, assertInstalledEmployeeOwner } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveLocalAttentionOwner } from '../remote/notification-session-scope';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { readEnrolledAccountDevices, type EnrolledAccountDevice } from '../remote/personal-device-enrollment';

// Each sample is one device-list request, so the clock is as slow as the
// promise allows: a computer is reported 5 to 10 minutes after it went offline.
const SAMPLE_MS = 5 * 60_000;
const SUSTAINED_MS = 2 * SAMPLE_MS;
const OFFLINE_MS = 5 * 60_000;
const RETRY_MS = 5 * 60_000;
const LEASE_MS = 2 * SAMPLE_MS + 60_000;
// A computer that is not first in line samples this often, only to take over
// when the first one stops reporting.
const STANDBY_SAMPLES = 3;
const namespace = 'employee-health-notices';
type Episode = {
  since: number; sampledAt: number; eventId: string;
  healthySince?: number; deliveredAt?: number; retryAt?: number;
};
const running = new WeakSet<FileStorageManager>();

/** Missing/invalid heartbeat data is unknown, rather than evidence of an outage. */
function heartbeatAge(device: EnrolledAccountDevice, now: number): number | undefined {
  const seen = device.lastSeen ? Date.parse(device.lastSeen) : NaN;
  return Number.isFinite(seen) && seen <= now ? now - seen : undefined;
}

function advance(previous: Episode | undefined, offline: boolean, now: number): Episode | undefined {
  const continuous = previous && now >= previous.sampledAt && now - previous.sampledAt <= (STANDBY_SAMPLES + 1) * SAMPLE_MS;
  if (!offline) {
    if (!previous || !previous.deliveredAt) return undefined;
    const healthySince = continuous ? previous.healthySince ?? now : now;
    return now - healthySince >= SUSTAINED_MS ? undefined : { ...previous, sampledAt: now, healthySince };
  }
  // A restart cannot turn an unobserved interval into sustained failure.
  // Delivered episodes remain armed until sustained recovery is observed.
  if (!previous || (!continuous && !previous.deliveredAt))
    return { since: now, sampledAt: now, eventId: 'employee-health:' + randomUUID() };
  return { ...previous, sampledAt: now, healthySince: undefined };
}

function minuteUtc(time: number): string {
  return new Date(time).toISOString().slice(11, 16) + ' UTC';
}

/** Account roster health is advisory. This monitor reports offline computers; it
 * never changes pairing, starts a remote tool, or interprets reachability as trust.
 * Authentication/channel refusals need their own authenticated incident producer.
 *
 * It watches this account's computers in its team, and, when this account owns
 * a team, every computer enrolled in that team: a team's demo computers can all
 * be down at once (Eglit, Miki and Joe on 2026-12-07), leaving no same-account
 * peer to observe them. Notices go to the computer's account and its team owner. */
export function startEmployeeHealthMonitor(storage: FileStorageManager): void {
  if (running.has(storage)) return;
  running.add(storage);
  const leases = container.resolve(DurableTaskRuntimeStore);
  const leaseOwner = 'employee-health:' + process.pid + ':' + randomUUID();
  let standby = 0;
  const schedule = () => {
    const timer = setTimeout(() => { void tick(); }, SAMPLE_MS);
    timer.unref?.();
  };
  const tick = async () => {
    try {
      const deviceId = getLocalSessionDeviceId();
      const identity = readInstalledEmployeeIdentity(storage.userDataPath);
      if (!identity || !deviceId) return;
      assertInstalledEmployeeOwner(identity, deviceId, (await readRemoteDeviceIdentity(storage.userDataPath)).fingerprint);
      const owner = (await resolveLocalAttentionOwner(storage, deviceId))?.trim().toLowerCase();
      if (!owner || !await leases.acquireLease('monitor:employee-health', leaseOwner, LEASE_MS)) return;
      const teamOwner = (device: EnrolledAccountDevice) => device.employeeTeam?.ownerEmail?.trim().toLowerCase() || undefined;
      const select = (list: EnrolledAccountDevice[]) => {
        const own = list.find(device => device.deviceId === deviceId);
        // Only this authenticated account's enrolled computers. A teammate's
        // computer is not ours merely because the roster permits discovery.
        if (!own?.owned || !own.employeeTeam?.id) return undefined;
        const peers = list.filter(device => device.owned && device.employeeTeam?.id === own.employeeTeam?.id);
        const watched = list.filter(device => peers.includes(device) || (!device.owned && device.employeeTeam?.id && teamOwner(device) === owner));
        return { own, peers, watched };
      };
      // The list kept since the last change says who there is to watch. Fresh
      // heartbeats cost a request, so only a computer with someone to watch asks,
      // and one that is not first in line asks at the slower standby pace.
      const known = select(await readEnrolledAccountDevices(storage));
      if (!known || !known.watched.some(device => device.deviceId !== deviceId)) return;
      const first = known.peers.map(device => device.deviceId).sort((a, b) => a.localeCompare(b))[0];
      if (first !== deviceId && ++standby % STANDBY_SAMPLES !== 0) return;
      const selected = select(await readEnrolledAccountDevices(storage, undefined, { refreshOnce: true }));
      if (!selected) return;
      const { own, peers, watched } = selected;
      const now = Date.now();
      // All observers use the same enrolled heartbeat roster to select one live
      // publisher. Local leases prevent overlapping app generations duplicating it.
      // Failover across different computers is best effort: no distributed lease
      // is claimed by this installation-local store.
      const observer = peers.filter(device => {
        const age = heartbeatAge(device, now);
        return device.isHealthy !== false && age !== undefined && age <= 2 * SAMPLE_MS;
      }).sort((a, b) => a.deviceId.localeCompare(b.deviceId))[0];
      if (observer?.deviceId !== deviceId) return;
      const key = createHash('sha256').update(JSON.stringify([owner, own.employeeTeam?.id])).digest('hex');
      const saved = await storage.get<Record<string, Episode>>(namespace, key) ?? {};
      const episodes: Record<string, Episode> = {};
      const pending: Array<{ device: EnrolledAccountDevice; episode: Episode; key: string }> = [];
      for (const device of watched) {
        if (device.deviceId === deviceId) continue;
        const age = heartbeatAge(device, now);
        // Key changes rearm only this peer if its enrolled identity changes.
        const peerKey = createHash('sha256').update(JSON.stringify([device.deviceId, device.publicKeyFingerprint])).digest('hex');
        if (age === undefined && device.isHealthy !== false) {
          if (saved[peerKey]) episodes[peerKey] = saved[peerKey];
          continue;
        }
        const offline = device.isHealthy === false || (age !== undefined && age >= OFFLINE_MS);
        const episode = advance(saved[peerKey], offline, now);
        if (!episode) continue;
        episodes[peerKey] = episode;
        // A stale heartbeat already proves its age; an unhealthy flag needs 5 observed minutes.
        const offlineFor = Math.max(now - episode.since, age ?? 0);
        if (offline && !episode.deliveredAt && offlineFor >= OFFLINE_MS && (episode.retryAt ?? 0) <= now)
          pending.push({ device, episode, key: peerKey });
      }
      // Removing disabled/de-enrolled peers also removes their retained episodes.
      await storage.put(namespace, key, episodes);
      for (const item of pending.slice(0, 5)) {
        if ((await resolveLocalAttentionOwner(storage, deviceId))?.trim().toLowerCase() !== owner ||
            JSON.stringify(readInstalledEmployeeIdentity(storage.userDataPath)) !== JSON.stringify(identity)) return;
        if (!await leases.acquireLease('monitor:employee-health', leaseOwner, LEASE_MS)) return;
        // Reserve before network work; failed delivery retries at most every 5 min.
        episodes[item.key] = { ...item.episode, retryAt: Date.now() + RETRY_MS };
        await storage.put(namespace, key, episodes);
        const name = item.device.deviceName?.replace(/\s+/g, ' ').trim().slice(0, 100) || 'An enrolled computer';
        const signedOut = Boolean(item.device.accountSignedOutAt);
        const seen = item.device.lastSeen ? Date.parse(item.device.lastSeen) : NaN;
        const lastSeen = Number.isFinite(seen) ? ' since ' + minuteUtc(seen) : '';
        const title = signedOut ? name + ' is signed out' : name + ' is offline' + lastSeen;
        const team = item.device.employeeTeam?.name?.replace(/\s+/g, ' ').trim().slice(0, 80);
        const body = signedOut
          ? 'Its Aglit account session ended, so it cannot take work or be reached. Sign in on ' + name + ' to reconnect it; this notice has not changed its access.'
          : (Number.isFinite(seen) ? 'Its last heartbeat was at ' + minuteUtc(seen) : 'Aglit reports it unhealthy') +
            (team ? ' (' + team + ')' : '') + '. The Aglit app there is not running or cannot reach Aglit: check that the computer is on and online, and start Aglit on it. ' +
            'If it is a VM, start its host app and the VM. This notice has not restarted it or changed its access.';
        const recipients = [...new Set([owner, teamOwner(item.device)].filter((email): email is string => Boolean(email)))];
        const data = {
          employeeId: identity.employeeId, deviceId, remoteDeviceId: item.device.deviceId,
          eventId: item.episode.eventId, createdAt: new Date(item.episode.since).toISOString(),
          preferenceCategory: 'employeeHealth' as const, urgent: true,
          deepLink: APP_SCHEME + '://dashboard?' + new URLSearchParams({ deviceId: item.device.deviceId }),
        };
        const { PushNotificationService } = await import('../remote/push-notification-service');
        const push = container.resolve(PushNotificationService);
        const result = await push.sendToUser(null, { type: 'task_updated', title, body, actionable: false, data },
          { type: 'task_updated', title, body, ...data }, { recipientEmails: recipients });
        if (push.wasDeliveredInApp(result) || result.some(value => value.success)) {
          episodes[item.key] = { ...item.episode, deliveredAt: Date.now() };
          await storage.put(namespace, key, episodes);
        }
      }
    } catch (error) {
      console.warn('[EmployeeHealth] Offline notification check failed:', error instanceof Error ? error.message : 'unavailable');
    } finally { schedule(); }
  };
  schedule();
}
