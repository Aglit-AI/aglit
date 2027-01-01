import { Notification, shell } from 'electron';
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
const maxAge = 10 * 60_000;

export function startTeamNotifications(storage: FileStorageManager): () => void {
  if (!Notification.isSupported()) return () => {};
  const seen = new Set<string>();
  const active = new Set<Notification>();
  let disposed = false;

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

    const current = async () => await isCurrentNotificationScope(storage, scope) &&
      !disposed && local === getLocalSessionDeviceId();
    if (!await current()) return;
    // Device labels come only from this account's roster. Do not fetch private
    // chat text or accept a URL from the sender, even for an actionable alert.
    const devices = await readEnrolledAccountDevices(storage, AbortSignal.timeout(5000)).catch(() => []);
    const label = devices.find(device => device.deviceId === target.deviceId)?.deviceName
      ?.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 70);
    if (!await current() || time < Date.now() - maxAge) return;
    const banner = new Notification({
      title: label ? 'Aglit · ' + label : 'Aglit',
      body: messages[category],
      silent: false,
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
    // Some OS versions never report dismissal. Bound retained click handlers.
    if (active.size > 64) active.delete(active.values().next().value!);
  }

  const stop = followDesktopBanners(storage, (data, scope) => {
    void receive(data, scope).catch(() => console.warn('[DesktopNotifications] Could not present account alert'));
  });
  return () => {
    disposed = true;
    stop();
    for (const banner of active) banner.close();
    active.clear();
  };
}
