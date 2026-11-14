import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { setMobileNotificationCategoryAsync } from '../notifications/mobileNotificationCategories';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { computerStorageBinding, type LocalComputerRef, type LocalComputerRegistry } from './computerRegistry';
import type { NativeTask, NativeTaskNotice } from './taskStore';

const marker = 'aglitLocalTask';
let activeAccount: string | null = null;
let activeRegistry: LocalComputerRegistry | null = null;
let epoch = 0;
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(action: () => Promise<T>) => { const result = queue.then(action); queue = result.catch(() => {}); return result; };
const current = (generation: number, namespace: string) => generation === epoch && activeAccount === namespace;
const receiptKey = (computer: LocalComputerRef, receiptId: string) => computerStorageBinding(computer).keyPrefix + 'task_notice_' + receiptId;
const writeReceipt = (key: string, value: string) => SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
function localData(request: Notifications.NotificationRequest) {
  const data = request.content.data, trigger = request.trigger as { type?: string } | null;
  if (!isNativeTaskNotification(data) || trigger?.type === 'push' || Object.keys(data).sort().join(',') !== 'accountNamespace,aglitLocalTask,computerId,noticeKind,receiptId' || !['due', 'succeeded', 'failed'].includes(String(data.noticeKind)) || typeof data.computerId !== 'string' || typeof data.accountNamespace !== 'string' || typeof data.receiptId !== 'string' || !/^[a-f0-9-]{36}$/.test(data.receiptId) || request.identifier !== `aglit-local-task-${data.receiptId}`) return null;
  return data as { computerId: string; accountNamespace: string; receiptId: string; noticeKind: NativeTaskNotice['kind'] };
}
async function readReceipt(computer: LocalComputerRef, receiptId: string): Promise<Receipt | null> {
  const raw = await SecureStore.getItemAsync(receiptKey(computer, receiptId));
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Receipt;
    return value && typeof value.taskId === 'string' && Boolean(value.taskId) && ['due', 'succeeded', 'failed'].includes(value.kind) && Number.isFinite(value.expires) && value.expires >= Date.now() && (value.sessionId === undefined || typeof value.sessionId === 'string') ? value : null;
  } catch { return null; }
}
type Receipt = { kind: NativeTaskNotice['kind']; taskId: string; sessionId?: string; expires: number };
export type NativeTaskNotificationTarget = { computer: LocalComputerRef; taskId: string; sessionId?: string };
let selectedTarget: NativeTaskNotificationTarget | null = null;
const targetListeners = new Set<(value: NativeTaskNotificationTarget) => void>();

export const isNativeTaskNotification = (data: unknown): boolean => Boolean(data && typeof data === 'object' && (data as Record<string, unknown>)[marker] === true);
export async function canPresentNativeTaskNotification(request: Notifications.NotificationRequest): Promise<boolean> {
  const data = localData(request), generation = epoch;
  if (!data || activeAccount !== data.accountNamespace) return false;
  const registry = activeRegistry;
  if (!registry || registry.accountNamespace !== data.accountNamespace) return false;
  let computer: LocalComputerRef;
  try { computer = await registry.get(data.computerId); } catch { return false; }
  if (!current(generation, data.accountNamespace) || registry !== activeRegistry || computer.accountNamespace !== data.accountNamespace) return false;
  const receipt = await readReceipt(computer, data.receiptId);
  return receipt?.kind === data.noticeKind && current(generation, data.accountNamespace);
}
export function subscribeNativeTaskNotificationTarget(listener: (target: NativeTaskNotificationTarget) => void) { targetListeners.add(listener); return () => { targetListeners.delete(listener); }; }
export function consumeNativeTaskNotificationTarget(computer: LocalComputerRef) {
  if (!selectedTarget || selectedTarget.computer.id !== computer.id || selectedTarget.computer.accountNamespace !== computer.accountNamespace) return null;
  const value = selectedTarget; selectedTarget = null; return value;
}
export function selectNativeTaskNotificationTarget(target: NativeTaskNotificationTarget) { selectedTarget = target; for (const listener of targetListeners) listener(target); }

/** Invalidate a loading or replaced native scope without deleting durable OS
 * reminders before the next verified account can retain its own notices. */
export function suspendNativeTaskNotifications() {
  activeAccount = null; activeRegistry = null; selectedTarget = null; ++epoch;
}

/** Local alerts never enter the encrypted remote-notification acceptance path. */
export function setNativeTaskNotificationAccount(namespace: string | null, registry: LocalComputerRegistry | null = null) {
  if (namespace !== null && (!registry || registry.accountNamespace !== namespace)) throw new Error('Verified native registry required for local notifications');
  activeRegistry = registry; activeAccount = namespace; selectedTarget = null; const generation = ++epoch;
  return serial(async () => {
    if (Platform.OS === 'web' || generation !== epoch) return;
    const pending = await Notifications.getAllScheduledNotificationsAsync();
    for (const item of pending) {
      if (generation !== epoch) return;
      if (isNativeTaskNotification(item.content.data) && item.content.data.accountNamespace !== namespace) await Notifications.cancelScheduledNotificationAsync(item.identifier);
    }
    const presented = await Notifications.getPresentedNotificationsAsync();
    for (const item of presented) {
      if (generation !== epoch) return;
      if (isNativeTaskNotification(item.request.content.data) && item.request.content.data.accountNamespace !== namespace) await Notifications.dismissNotificationAsync(item.request.identifier);
    }
  });
}

export async function requestNativeTaskNotificationPermission() {
  if (Platform.OS === 'web' || AppState.currentState !== 'active') return false;
  const current = await Notifications.getPermissionsAsync();
  if (current.granted || current.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL) return true;
  if (!current.canAskAgain) return false;
  const granted = await Notifications.requestPermissionsAsync();
  return granted.granted || granted.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
}

export function createNativeTaskNotifications(computer: LocalComputerRef) {
  const storage = computerStorageBinding(computer), prefix = storage.keyPrefix + 'task_notice_', indexKey = prefix + 'index';
  const owned = (generation: number) => current(generation, computer.accountNamespace);
  const schedule = async (notice: NativeTaskNotice, generation: number, at?: Date) => {
    if (Platform.OS === 'web' || !owned(generation)) return;
    const permission = await Notifications.getPermissionsAsync();
    if (!owned(generation) || !(permission.granted || permission.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL)) return;
    if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('local-tasks', { name: 'Tasks on this phone', importance: Notifications.AndroidImportance.DEFAULT });
    await setMobileNotificationCategoryAsync('local_task', [{ identifier: 'view_local_task', buttonTitle: 'View task', options: { opensAppToForeground: true } }]);
    const receiptId = Crypto.randomUUID(), identifier = `aglit-local-task-${receiptId}`;
    const receipt: Receipt = { kind: notice.kind, taskId: notice.task.id, ...(notice.run?.sessionId || notice.task.chatSessionId ? { sessionId: notice.run?.sessionId ?? notice.task.chatSessionId } : {}), expires: Math.max(Date.now(), at?.getTime() ?? 0) + 30 * 86400000 };
    const raw = await SecureStore.getItemAsync(indexKey), ids: string[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))) throw new Error('Saved local notification receipts are invalid');
    const pending = await Notifications.getAllScheduledNotificationsAsync();
    const presented = await Notifications.getPresentedNotificationsAsync();
    const live = new Set([...pending.map(item => item.content.data), ...presented.map(item => item.request.content.data)]
      .filter(data => isNativeTaskNotification(data) && data.accountNamespace === computer.accountNamespace && data.computerId === computer.id)
      .map(data => data.receiptId));
    const retained = [...new Set([...ids.filter(id => live.has(id)), ...ids.slice(-47), receiptId])];
    // Never evict a receipt while its OS notification can still be opened.
    if (retained.length > 256 || !owned(generation)) return;
    await writeReceipt(prefix + receiptId, JSON.stringify(receipt));
    await writeReceipt(indexKey, JSON.stringify(retained));
    for (const old of ids.filter(id => !retained.includes(id))) await SecureStore.deleteItemAsync(prefix + old);
    if (!owned(generation)) return;
    const title = notice.kind === 'due' ? `${notice.task.name} is due` : notice.kind === 'failed' ? `⚠️ Task needs attention (${notice.task.ticketId})` : `${notice.task.trigger.length ? '🔁' : '✨'} Task run finished (${notice.task.ticketId})`;
    await Notifications.scheduleNotificationAsync({ identifier, content: { title, body: notice.body.slice(0, 1000), categoryIdentifier: 'local_task', data: { [marker]: true, computerId: computer.id, accountNamespace: computer.accountNamespace, receiptId, noticeKind: notice.kind } }, trigger: at ? { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, ...(Platform.OS === 'android' ? { channelId: 'local-tasks' } : {}) } : Platform.OS === 'android' ? { channelId: 'local-tasks' } : null });
    if (!owned(generation)) { await Notifications.cancelScheduledNotificationAsync(identifier); await Notifications.dismissNotificationAsync(identifier); }
  };
  return {
    notify: (notice: NativeTaskNotice) => { const generation = epoch; return serial(() => schedule(notice, generation)); },
    reschedule: (tasks: NativeTask[]) => { const generation = epoch; return serial(async () => {
      if (Platform.OS === 'web' || !owned(generation)) return;
      const pending = await Notifications.getAllScheduledNotificationsAsync();
      for (const item of pending) {
        if (!owned(generation)) return;
        if (isNativeTaskNotification(item.content.data) && item.content.data.noticeKind === 'due' && item.content.data.accountNamespace === computer.accountNamespace && item.content.data.computerId === computer.id) await Notifications.cancelScheduledNotificationAsync(item.identifier);
      }
      // iOS limits pending local notifications. Keep the next 32 due reminders;
      // foreground/resume reconciles them again without inventing a background runner.
      const due = tasks.filter(task => task.status === 'active' && task.nextRunAt && Date.parse(task.nextRunAt) > Date.now()).sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!)).slice(0, 32);
      for (const task of due) await schedule({ task, kind: 'due', body: 'Open Aglit to run this task. Saved work stays on this phone.' }, generation, new Date(task.nextRunAt!));
    }); },
  };
}

export async function resolveNativeTaskNotification(response: Notifications.NotificationResponse, registry: LocalComputerRegistry): Promise<NativeTaskNotificationTarget | null> {
  const data = localData(response.notification.request);
  if (!data || data.accountNamespace !== registry.accountNamespace || activeAccount !== registry.accountNamespace || !['expo.modules.notifications.actions.DEFAULT', 'view_local_task'].includes(response.actionIdentifier)) return null;
  const generation = epoch;
  let computer: LocalComputerRef;
  try { computer = await registry.get(data.computerId); } catch { return null; }
  const receipt = await readReceipt(computer, data.receiptId);
  if (!receipt || receipt.kind !== data.noticeKind || !current(generation, computer.accountNamespace)) return null;
  return { computer, taskId: receipt.taskId, ...(receipt.sessionId ? { sessionId: receipt.sessionId } : {}) };
}
