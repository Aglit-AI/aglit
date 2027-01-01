import { nativeImage, Notification, shell } from 'electron';
import { buildChatSessionPath, isDesktopChatCategory, readChatSessionTarget, type DesktopChatCategory } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getAppBaseUrl } from '../api/src/config/remote-config';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { followDesktopBanners, isCurrentNotificationScope } from '../api/src/services/remote/account-notification-revisions';
import { readEnrolledAccountDevices } from '../api/src/services/remote/personal-device-enrollment';

const messages: Record<DesktopChatCategory, string> = {
  taskCreated: 'A new task was created.',
  taskCompleted: 'A task finished.',
  taskUpdates: 'A task was updated.',
  todoCompleted: 'A to-do was completed.',
  todoCancelled: 'A to-do was cancelled.',
  approvals: 'An action needs your approval.',
  clarifications: 'A task needs your input.',
  chatReplies: 'You have a new reply.',
  stalledChats: 'A task has stopped and needs attention.',
  reviews: 'A task is ready for review.',
};

const validId = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const previewTimeoutMs = 25_000;
const maxAge = 10 * 60_000;

function previewText(value: unknown, limit: number): string {
  return typeof value === 'string' ? Array.from(value.replace(
    /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' '
  ).trim()).slice(0, limit).join('') : '';
}

// Only request the saved presentation. The source rechecks the viewer and
// recipient list over the encrypted channel. This never marks the chat read.
async function preview(storage: FileStorageManager,
  target: NonNullable<ReturnType<typeof readChatSessionTarget>>, eventId: string) {
  if (!validId.test(eventId)) return;
  const { deviceId, employeeId, sessionId } = target;
  const signal = AbortSignal.timeout(previewTimeoutMs);
  const { requestNativeWorkspace } = await import('../api/src/services/devices/native-workspace-request');
  const response = await requestNativeWorkspace(storage, {
    target_device_id: deviceId,
    operation: {
      operationId: 'getChatNotificationPresentation',
      pathParams: { sessionId, eventId },
      query: { deviceId, employeeId },
    },
  }, async () => { throw Error('Remote notification required'); }, signal);
  if (signal.aborted || response.status >= 500 || response.status === 408 || response.status === 404) {
    throw Error('Notification preview unavailable');
  }
  if (!response.ok) return;
  const content = await response.json() as { title?: unknown; body?: unknown; thumbnailJpeg?: unknown };
  const body = previewText(content.body, 300);
  if (!body || signal.aborted) return;
  const icon = await notificationIcon(content.thumbnailJpeg).catch(() => undefined);
  return { title: previewText(content.title, 90), body, icon };
}

async function notificationIcon(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('/9j/') || value.length > 98304) return;
  const { default: sharp } = await import('sharp');
  const input = sharp(Buffer.from(value, 'base64'), { limitInputPixels: 480 * 320 });
  if ((await input.metadata()).format !== 'jpeg') return;
  const icon = nativeImage.createFromBuffer(await input.png().toBuffer());
  return icon.isEmpty() ? undefined : icon;
}

function bannerTitle(label: string, title: string | undefined) {
  if (!title) return label || 'Aglit';
  if (!label) return title;
  const name = label.normalize('NFKC').toLowerCase();
  const text = title.normalize('NFKC').toLowerCase();
  const escaped = name.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  const named = new RegExp('(?:^|[^\\p{L}\\p{N}_])' + escaped + '(?:$|[^\\p{L}\\p{N}_])', 'u');
  return named.test(text) ? title : label + ' · ' + title;
}

function xmlText(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function startTeamNotifications(storage: FileStorageManager): () => void {
  if (!Notification.isSupported()) return () => {};
  const seen = new Set<string>();
  const active = new Set<Notification>();
  let disposed = false;
  let nextBanner = 0;
  let routineQueue = Promise.resolve();
  const shutdown = new AbortController();
  function pause(ms: number) {
    return new Promise<void>(resolve => {
      if (disposed || ms <= 0) return resolve();
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        shutdown.signal.removeEventListener('abort', done);
        resolve();
      }
      shutdown.signal.addEventListener('abort', done, { once: true });
    });
  }
  const pending = new Map<string, {
    timer: ReturnType<typeof setTimeout>; count: number; time: number; completion: boolean; show: (count: number) => void;
  }>();

  async function receive(input: unknown, scope: string) {
    if (!input || typeof input !== 'object') return;
    const data = input as Record<string, unknown>;
    const target = readChatSessionTarget(data);
    const { eventId, category, createdAt } = data;
    if (!target || !Object.values(target).every(id => validId.test(id)) ||
        !isDesktopChatCategory(category) || typeof eventId !== 'string' || !eventId.trim() ||
        eventId.length > 512 || typeof createdAt !== 'string') return;
    const time = Date.parse(createdAt);
    const local = getLocalSessionDeviceId();
    if (!Number.isFinite(time) || time > Date.now() + 60_000 || time < Date.now() - maxAge ||
        !local || target.deviceId === local) return;
    const key = JSON.stringify([scope, target.deviceId, eventId]);
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > 512) seen.delete(seen.values().next().value!);

    const show = (count: number) => {
      void present(target, scope, local, time, eventId, category, count)
        .catch(() => console.warn('[DesktopNotifications] Could not display banner'));
    };
    if (category === 'approvals') return show(1);
    const group = JSON.stringify([scope, local, target.deviceId, target.employeeId, target.sessionId]);
    const completion = category === 'todoCompleted';
    const batch = pending.get(group);
    if (batch) {
      batch.count++;
      // Never let a routine completion displace a reply or request for input.
      if (batch.completion !== completion ? !completion : time >= batch.time) {
        Object.assign(batch, { time, completion, show });
      }
      return;
    }
    // Fixed window so a chat that keeps updating cannot postpone a banner forever.
    if (pending.size >= 128) flush(pending.keys().next().value!);
    pending.set(group, { timer: setTimeout(() => flush(group), 30_000), count: 1, time, completion, show });
  }

  function flush(group: string) {
    const batch = pending.get(group);
    if (!batch) return;
    clearTimeout(batch.timer);
    pending.delete(group);
    if (!disposed) batch.show(batch.count);
  }

  async function present(target: NonNullable<ReturnType<typeof readChatSessionTarget>>, scope: string,
    local: string, time: number, eventId: string, category: DesktopChatCategory, count: number) {
    const current = async () => await isCurrentNotificationScope(storage, scope) &&
      !disposed && local === getLocalSessionDeviceId();
    if (!await current()) return;
    const urgent = category === 'approvals';
    const deadline = AbortSignal.timeout(urgent ? 3000 : 2 * previewTimeoutMs + 2000);
    async function loadDetails() {
      try {
        return await preview(storage, target, eventId);
      } catch {
        if (urgent || disposed) return;
        await pause(1200);
        if (deadline.aborted || disposed || !await current()) return;
        return preview(storage, target, eventId);
      }
    }
    const [devices, details] = await Promise.all([
      readEnrolledAccountDevices(storage, AbortSignal.timeout(category === 'approvals' ? 2500 : 5000)).catch(() => []),
      Promise.race([
        loadDetails().catch(() => undefined),
        new Promise<undefined>(resolve => deadline.addEventListener('abort', () => resolve(undefined), { once: true })),
      ]),
    ]);
    const label = previewText(devices.find(device => device.deviceId === target.deviceId)?.deviceName, 70);
    if (disposed) return;
    if (!details) {
      console.warn('[DesktopNotifications] Preview unavailable', category, deadline.aborted ? 'deadline' : 'lookup');
      // A bare completion gives no indication of which step finished.
      if (category === 'todoCompleted') return;
    }
    if (urgent) return display();
    // Separate bursts across chats. Approvals bypass the queue and reset the gap.
    const queued = routineQueue.then(display);
    routineQueue = queued.catch(() => {});
    return queued;

    async function display() {
      while (!disposed) {
        if (time < Date.now() - maxAge) return;
        if (!urgent) await pause(nextBanner - Date.now());
        if (disposed || !await current() || time < Date.now() - maxAge) return;
        if (urgent || Date.now() >= nextBanner) break;
      }
      if (disposed) return;
      const title = bannerTitle(label, details?.title) + (count > 1 ? ' · ' + count + ' updates' : '');
      const body = details?.body || messages[category];
      const banner = new Notification({
        title, body, silent: category !== 'approvals',
        // Custom toast XML replaces Electron's icon binding. Use its native
        // image template on both platforms whenever there is a thumbnail.
        ...(details?.icon ? { icon: details.icon } : {}),
        ...(process.platform === 'win32' && !details?.icon ? {
          toastXml: '<toast duration="long"><visual><binding template="ToastGeneric"><text>' +
            xmlText(title) + '</text><text>' + xmlText(body) + '</text></binding></visual>' +
            (category === 'approvals' ? '' : '<audio silent="true"/>') + '</toast>',
        } : {}),
      });
      active.add(banner);
      const release = () => { active.delete(banner); };
      banner.once('close', release);
      banner.once('failed', () => {
        release();
        console.warn('[DesktopNotifications] OS presentation failed');
      });
      banner.once('click', () => {
        release();
        void (async () => {
          if (!await current()) return;
          const origin = new URL(getAppBaseUrl());
          if (origin.protocol !== 'https:') return;
          if (/^(dev|staging)\.aglit\.ai$/.test(origin.hostname)) origin.hostname = 'console.' + origin.hostname;
          const destination = new URL(buildChatSessionPath(target), origin.origin);
          if (destination.origin === origin.origin) await shell.openExternal(destination.href);
        })().catch(() => console.warn('[DesktopNotifications] Could not open the original chat'));
      });
      banner.show();
      nextBanner = Date.now() + 6000;
      // Some OS versions never report dismissal. Bound retained click handlers.
      if (active.size > 64) active.delete(active.values().next().value!);
    }
  }

  const stop = followDesktopBanners(storage, (data, scope) => {
    void receive(data, scope).catch(() => console.warn('[DesktopNotifications] Could not present account alert'));
  });
  return () => {
    disposed = true;
    shutdown.abort();
    stop();
    for (const batch of pending.values()) clearTimeout(batch.timer);
    pending.clear();
    for (const banner of active) banner.close();
    active.clear();
  };
}
