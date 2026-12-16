import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { buildEmployeeChatPath, buildRuntimeApiPath, RuntimeApiEndpoint } from '@aglit-ai/types';
import { detectMobileEmbed } from '../utils/mobileEmbed';
import { getMobileComputersBridge } from '../../../host-setup-shared/src/contracts/mobile-computers';
import { mobileNativeRuntimeDeviceId, mobileNativeRuntimeEmployeeId, privateNativeRuntimeResponse } from '../api/private-native-runtime';
import { notificationLocalDeviceId } from '../api/local-device-transport';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  hasNativeNotificationAttention,
  requestNativeNotificationDeviceAction,
} from '@aglit-ai/public-api-client/browser-native-bootstrap';

import { runtimeAPI } from '../api/runtime-api';
import { getRemoteDeviceId } from '../config/api';
import { requestScopedRemoteRaw } from '../api/scoped-remote-request';
import type { ActiveSession } from './internal/sseSubscriptionManager';
import { oversightKey, type OpenTodoChat, type ReviewChat, type OversightItem } from '../components/approvalOversightModel';
import { isApprovalDecided, useApprovalDecisionsVersion } from '../components/approvals/approvalDecisions';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { readActiveChatSnapshot } from '../utils/activeChatSnapshot';
import { deviceCooldownRemaining } from '../utils/deviceReachability';

export type NotificationDevice = { deviceId: string; employeeId?: string | null; deviceName?: string };
/** A task paused by a durable wait. Informational: it never adds to the action count. */
export type WaitingChat = {
  deviceId: string; sessionId: string; employeeId: string; taskId: string; taskName: string;
  ticketId?: string; waitingOn: string; since?: string; deadlineAt?: string;
};

const needsAttention = (session: ActiveSession) =>
  Boolean(session.hasPendingApproval || session.awaitingUserMessage || session.pausedAction?.status === 'pending');
const todoKey = (row: Pick<OpenTodoChat, 'deviceId' | 'employeeId' | 'sessionId'>) =>
  JSON.stringify(['todo', row.deviceId, row.employeeId, row.sessionId]);
// A pending-state change re-reads the approval items soon; other chat lifecycle
// changes coalesce. While Notifications is open each computer pushes its to-do
// inventory; only legacy peers without that feed need periodic reconciliation.
const PENDING_REFRESH_MS = 500;
const LIFECYCLE_REFRESH_MS = 5_000;
const LEGACY_ATTENTION_RECONCILE_MS = 60_000;

type AttentionFrame = {
  sessions?: unknown; follow?: unknown; todoAttentionIncomplete?: unknown;
  reviewChats?: unknown; openTodoChats?: unknown; waitingChats?: unknown;
};
type DeviceAttention = {
  openTodoChats: OpenTodoChat[]; reviewChats: ReviewChat[]; waitingChats: WaitingChat[]; incomplete: boolean;
};
const rowsOf = (value: unknown): Array<Record<string, any>> =>
  Array.isArray(value) ? value.filter(row => row && typeof row === 'object') : [];
/** One computer's to-do inventory from a snapshot or a pushed frame, tagged with its device. */
function parseAttention(frame: AttentionFrame, deviceId: string): DeviceAttention {
  return {
    waitingChats: rowsOf(frame.waitingChats).filter(row => row.sessionId && row.employeeId && row.taskId &&
      typeof row.waitingOn === 'string').map(row => ({ ...row, deviceId }) as WaitingChat),
    reviewChats: rowsOf(frame.reviewChats).filter(row => row.sessionId && row.employeeId && row.taskId)
      .map(row => ({ ...row, deviceId }) as ReviewChat),
    openTodoChats: rowsOf(frame.openTodoChats).filter(row => row.sessionId && row.employeeId &&
      Number.isSafeInteger(row.openTodoCount) && row.openTodoCount >= 1).map(row => ({ ...row, deviceId }) as OpenTodoChat),
    incomplete: frame.todoAttentionIncomplete === true,
  };
}

/** A computer's counts, sent before its first full frame while the card details load. */
type AttentionCount = { requests: number; todos: number; reviews: number };
const countOf = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;

/** Follow a computer's active-chat stream and report each full sessions frame. */
async function followActiveSessions(
  response: Response, signal: AbortSignal, onFrame: (sessions: ActiveSession[], frame: AttentionFrame) => void,
  onCount?: (count: AttentionCount) => void,
): Promise<void> {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
    throw new Error(`Active chat stream unavailable (${response.status})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const stop = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', stop, { once: true });
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 2 * 1024 * 1024) throw new Error('Active chat frame too large');
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        let event: AttentionFrame & { type?: string; requests?: unknown; todos?: unknown; reviews?: unknown };
        try { event = JSON.parse(data); } catch { continue; }
        if (event?.type === 'attentionCount') {
          onCount?.({ requests: countOf(event.requests), todos: countOf(event.todos), reviews: countOf(event.reviews) });
          continue;
        }
        if (event?.type === 'sessions' && Array.isArray(event.sessions)) onFrame(event.sessions as ActiveSession[], event);
      }
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

/**
 * Stop waiting when the signal fires. Relay authorization is shared by every caller
 * of a computer and keeps its own longer timeout, so a caller's signal alone does not
 * end the wait on an unreachable computer.
 */
function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function notificationStream(deviceId: string, signal: AbortSignal, mode: 'snapshot' | 'follow' | 'changes') {
  const local = deviceId === mobileNativeRuntimeDeviceId();
  const url = new URL(local ? buildRuntimeApiPath(RuntimeApiEndpoint.ACTIVE_CHATS_STREAM, {})
    : runtimeAPI.getActiveSessionsStreamUrl(null, { deviceId }), window.location.origin);
  if (mode !== 'changes') url.searchParams.set('todoAttention', 'true');
  if (mode === 'follow') url.searchParams.set('follow', 'true');
  const path = url.pathname + url.search;
  return local ? privateNativeRuntimeResponse('GET', path, undefined, { signal, stream: true })
    : requestScopedRemoteRaw({ deviceId }, path, { method: 'GET', signal, headers: { Accept: 'text/event-stream' } });
}

const SNAPSHOT_WAIT_MS = 6_000;
const REQUEST_READ_WAIT_MS = 6_000;
const transientReadFailure = (status?: number) =>
  status == null || [408, 429, 500, 502, 503, 504].includes(status);
type PendingTarget = { sessionId: string; employeeId?: string; approvalRevision?: string };
const targetKey = (row: PendingTarget) => JSON.stringify([row.employeeId, row.sessionId]);
function mergeAttention(current: DeviceAttention, previous?: DeviceAttention): DeviceAttention {
  if (!current.incomplete || !previous) return current;
  const updated = new Set([...current.openTodoChats, ...current.reviewChats, ...current.waitingChats].map(targetKey));
  const unchanged = (row: PendingTarget) => !updated.has(targetKey(row));
  return {
    incomplete: true,
    openTodoChats: [...current.openTodoChats, ...previous.openTodoChats.filter(unchanged)],
    reviewChats: [...current.reviewChats, ...previous.reviewChats.filter(unchanged)],
    waitingChats: [...current.waitingChats, ...previous.waitingChats.filter(unchanged)],
  };
}
function pendingTargets(sessions: ActiveSession[], todos: unknown): PendingTarget[] {
  const targets = new Map<string, PendingTarget>();
  for (const { employeeId, sessionId, pausedAction } of sessions.filter(needsAttention)) {
    if (employeeId && sessionId) targets.set(JSON.stringify([employeeId, sessionId]),
      { employeeId, sessionId, approvalRevision: pausedAction?.id });
  }
  for (const { employeeId, sessionId, approvalRevision, openTodoCount } of rowsOf(todos)) {
    if (typeof employeeId === 'string' && employeeId && typeof sessionId === 'string' && sessionId &&
        Number.isSafeInteger(openTodoCount) && openTodoCount > 0 &&
        typeof approvalRevision === 'string' && /^[a-f0-9]{64}$/.test(approvalRevision))
      targets.set(JSON.stringify([employeeId, sessionId]), { employeeId, sessionId, approvalRevision });
  }
  return [...targets.values()];
}
const pendingKeyOf = (targets: PendingTarget[]) => JSON.stringify(targets.map(
  row => [targetKey(row), row.approvalRevision]).sort());
type DeviceInventory = {
  items: OversightItem[]; todoChats: OpenTodoChat[]; reviewChats: ReviewChat[]; waitingChats: WaitingChat[];
  incomplete: boolean; snapshotUnavailable: boolean; snapshotStatus?: number; approvalReadFailed?: boolean; retryableApprovalFailure?: boolean;
  pending: PendingTarget[]; snapshotStarted?: number;
};

// A previous failed read can leave an empty cache entry. It is not a reason
// to withhold the first verified cards while individual approvals are read.
function hasCards(rows?: DeviceInventory) {
  return Boolean(rows && (rows.items.length || rows.todoChats.length || rows.reviewChats.length));
}

/**
 * One computer's requests and to-do inventory, read on its own e2e connection.
 * When the computer does not answer, its last verified rows stay listed (marked
 * incomplete) instead of emptying the list; each card re-verifies before acting.
 * A row that is `settled` (decided in this window, or shown as no longer pending by a
 * live frame) is never carried over: a slow computer must not bring back a request
 * that was already decided.
 */
async function readDeviceInventory(
  deviceId: string, targets: readonly PendingTarget[], signal: AbortSignal, previous: DeviceInventory | undefined,
  settled: (row: OversightItem) => boolean,
  liveFrame?: AttentionFrame,
  publishSnapshot?: (rows: DeviceInventory) => void,
): Promise<DeviceInventory> {
  const items = new Map<string, OversightItem>();
  const endedLocalRequests = new Set<string>();
  const openTodoChats = new Map<string, OpenTodoChat>();
  const reviewChats: ReviewChat[] = [];
  const waitingChats: WaitingChat[] = [];
  let incomplete = false;
  let snapshotUnavailable = false;
  let snapshotStatus: number | undefined;
  let approvalReadFailed = false;
  let retryableApprovalFailure = false;
  // A read backed by a cached stream frame is not an independent snapshot.
  const started = performance.now();
  let snapshotStarted = previous?.snapshotStarted;
  const result = () => {
    const chatsWithInput = new Set([...items.values()]
      .map(row => JSON.stringify([row.deviceId, row.employeeId, row.sessionId])));
    const todoChats = [...openTodoChats.entries()].filter(([key]) => !chatsWithInput.has(key)).map(([, row]) => row);
    return {
      items: [...items.values()], todoChats, reviewChats, waitingChats, incomplete,
      snapshotUnavailable, snapshotStatus, approvalReadFailed, retryableApprovalFailure, snapshotStarted, pending: discovered,
    };
  };
  let discovered: PendingTarget[] = [...targets];
  const nativeSnapshot = hasNativeNotificationAttention() && deviceId !== notificationLocalDeviceId();
  // The native bridge bounds both queue admission and the signed read. A web
  // timeout started before admission can cancel an entire second batch of devices.
  const snapshotSignal = nativeSnapshot ? signal : AbortSignal.any([signal, AbortSignal.timeout(SNAPSHOT_WAIT_MS)]);
  const appendAttention = (event: unknown) => {
    const attention = mergeAttention(parseAttention(event as AttentionFrame, deviceId), previous && {
      openTodoChats: previous.todoChats, reviewChats: previous.reviewChats,
      waitingChats: previous.waitingChats, incomplete: previous.incomplete,
    });
    waitingChats.push(...attention.waitingChats);
    reviewChats.push(...attention.reviewChats);
    if (attention.incomplete) incomplete = true;
    for (const row of attention.openTodoChats)
      openTodoChats.set(JSON.stringify([deviceId, row.employeeId, row.sessionId]), row);
    return event;
  };
  try {
    let sessions: ActiveSession[];
    if (liveFrame && Array.isArray(liveFrame.sessions)) {
      appendAttention(liveFrame);
      sessions = (liveFrame.sessions as ActiveSession[]).filter(needsAttention);
    } else if (nativeSnapshot) {
      const frame = await requestNativeNotificationDeviceAction<AttentionFrame>(
        { deviceId, signal: snapshotSignal }, { operation: 'attentionSnapshot' });
      if (!Array.isArray(frame?.sessions)) throw new Error('No verified notification inventory');
      appendAttention(frame);
      sessions = (frame.sessions as ActiveSession[]).filter(needsAttention);
    } else {
      const response = await bounded(notificationStream(deviceId, snapshotSignal, 'snapshot'), snapshotSignal);
      sessions = await bounded(readActiveChatSnapshot(response, async event => appendAttention(event), needsAttention), snapshotSignal);
    }
    if (!liveFrame && !incomplete) snapshotStarted = started;
    // A fresh snapshot owns absence too. Old client-only/native-thread rows
    // must not keep querying chats that are no longer pending.
    discovered = pendingTargets(sessions, [...openTodoChats.values()]);
    if (deviceId === mobileNativeRuntimeDeviceId()) {
      // Local approvals live in the phone session store. There is no remote
      // oversight endpoint for them. Keep the decision in the original chat.
      for (const { sessionId, employeeId, pausedAction: action, title } of sessions) {
        if (!sessionId || !employeeId || !action?.id || action.status !== 'pending' ||
            action.employeeId !== employeeId || action.sessionId !== sessionId ||
            employeeId !== mobileNativeRuntimeEmployeeId()) {
          incomplete = true;
          continue;
        }
        if (action.executionDisconnected && action.type !== 'manual') {
          endedLocalRequests.add(action.id);
          continue;
        }
        const context = { id: action.id, sessionId, employeeId, deviceId, taskName: title,
          requestedAt: new Date(action.createdAt).toISOString(),
          chatPath: buildEmployeeChatPath(employeeId, { sessionId, deviceId }) };
        const row: OversightItem = action.userInputRequest
          ? { ...context, kind: 'clarification', question: action.message || 'Open this chat to answer.' }
          : { ...context, kind: 'approval', toolName: action.tool?.name || 'Phone action',
              reason: action.message || 'Review this action on your phone.', canApprove: false,
              denialReason: 'Open the original chat to review this action.' };
        items.set(oversightKey(row), row);
      }
      if (!incomplete) return result();
    }
  } catch (error) {
    incomplete = true;
    snapshotUnavailable = true;
    if (nativeSnapshot) snapshotStatus = (error as { status?: number })?.status;
    if (previous) {
      // Keep the last verified inventory of a computer that did not answer.
      reviewChats.splice(0, reviewChats.length, ...previous.reviewChats);
      waitingChats.splice(0, waitingChats.length, ...previous.waitingChats);
      openTodoChats.clear();
      for (const row of previous.todoChats) openTodoChats.set(JSON.stringify([deviceId, row.employeeId, row.sessionId]), row);
    }
  }
  if (incomplete && previous) {
    // A partial projection cannot establish that a stopped chat's request is gone.
    const known = new Set(discovered.map(targetKey));
    discovered.push(...previous.pending.filter(target => !known.has(targetKey(target))));
  }
  if (signal.aborted) return result();
  // A verified phone snapshot already contains review and stopped-work cards.
  // Let them render while the bridge checks individual approval sessions. Never
  // replace existing requests or expose a stopped card for a pending session.
  const pending = new Set(discovered.map(targetKey));
  const publishProgress = () => {
    if (!nativeSnapshot || hasCards(previous) || snapshotUnavailable || signal.aborted ||
        !pending.size || !publishSnapshot) return;
    const rows = result();
    const todoChats = rows.todoChats.filter(row => !pending.has(targetKey(row)));
    if (rows.items.length || todoChats.length || rows.reviewChats.length)
      publishSnapshot({ ...rows, todoChats });
  };
  publishProgress();
  const readApproval = async (target: PendingTarget) => {
    if (deviceId === mobileNativeRuntimeDeviceId()) {
      for (const row of previous?.items ?? []) {
        if (!endedLocalRequests.has(row.id) && targetKey(target) === targetKey(row) &&
            !settled(row) && !items.has(oversightKey(row)))
          items.set(oversightKey(row), row);
      }
      return;
    }
    if (!target.employeeId) {
      incomplete = true;
      return;
    }
    try {
      const requestSignal = nativeSnapshot ? signal : AbortSignal.any([signal, AbortSignal.timeout(REQUEST_READ_WAIT_MS)]);
      const response = await bounded(runtimeAPI.listApprovalOversight(target.sessionId, target.employeeId, {
        deviceId, signal: requestSignal,
      }), requestSignal);
      if (!Array.isArray(response.items) || response.items.some(row =>
        row.deviceId !== deviceId || row.employeeId !== target.employeeId || row.sessionId !== target.sessionId)) {
        incomplete = true;
        return;
      }
      for (const row of response.items) {
        // Older desktops identify expired tools only by this exact reason.
        // Other disabled approvals can still be actionable in the original chat.
        if (row.kind === 'approval' && !row.canApprove &&
            row.denialReason === 'This tool call ended. Open the original chat to reject the old request and ask for a new one.') continue;
        items.set(oversightKey(row), row);
      }
    } catch (error) {
      incomplete = true;
      approvalReadFailed = true;
      if (transientReadFailure((error as { status?: number } | null)?.status)) retryableApprovalFailure = true;
      for (const row of previous?.items ?? [])
        if (row.sessionId === target.sessionId && row.employeeId === target.employeeId && !settled(row)) items.set(oversightKey(row), row);
    }
  };
  if (nativeSnapshot) {
    // A busy employee must not fill the entire bridge queue and time out
    // other computers before they start. Keep two reads per computer in flight.
    let cursor = 0;
    const worker = async () => {
      while (cursor < discovered.length && !signal.aborted) {
        const target = discovered[cursor++]!;
        const before = items.size;
        await readApproval(target);
        pending.delete(targetKey(target));
        // Reveal the first verified request even if the next one stalls.
        if (before === 0 && items.size > 0) publishProgress();
      }
    };
    await Promise.all([worker(), worker()]);
  } else {
    await Promise.all(discovered.map(readApproval));
  }
  return result();
}

/** Use the authorized action inventory for the badge and the Notifications dialog.
 * While `live`, each computer pushes its to-do inventory and active chats on one
 * stream: a request someone else answers leaves the list at once, and only a
 * pending-request change re-reads approval items. */
function subscribeToPhoneDevice(listener: () => void) {
  window.addEventListener('aglit-local-device-changed', listener);
  return () => window.removeEventListener('aglit-local-device-changed', listener);
}

function subscribeToBridge(listener: (event: Event) => void) {
  window.addEventListener('aglitMobileBridgeReady', listener);
  window.addEventListener('aglit-mobile-computers-changed', listener);
  window.addEventListener('aglitMobileBridgeRuntimeUpdated', listener);
  return () => {
    window.removeEventListener('aglitMobileBridgeReady', listener);
    window.removeEventListener('aglit-mobile-computers-changed', listener);
    window.removeEventListener('aglitMobileBridgeRuntimeUpdated', listener);
  };
}

export function useNotificationActionCount(devices: readonly NotificationDevice[] | string, { live = false, paused = false, panelOpen = false }: { live?: boolean; paused?: boolean; panelOpen?: boolean } = {}) {
  const owner = useWebChatDockStore(state => state.accountScopeKey);
  const phoneDeviceId = useSyncExternalStore(subscribeToPhoneDevice, notificationLocalDeviceId, () => null);
  const privatePhone = mobileNativeRuntimeDeviceId();
  const computers = useSyncExternalStore(subscribeToBridge, getMobileComputersBridge, () => null);
  const account = privatePhone ? JSON.stringify([owner, privatePhone, computers?.notificationScope]) : owner;
  const hasRoster = Boolean(privatePhone && computers?.notificationDevices && computers.notificationAction);
  const roster = useQuery({
    queryKey: ['notification-phone-roster', account], enabled: !paused && hasRoster,
    staleTime: 60_000,
    // A cold Mini Computer can ask while native is publishing the new roster.
    // One delayed read of the same visible account is enough. Never poll.
    retry: (failures, error) => failures === 0 && !document.hidden &&
      computers === getMobileComputersBridge() && transientReadFailure((error as { status?: number })?.status),
    retryDelay: 1_500,
    queryFn: async () => {
      if (document.hidden || computers !== getMobileComputersBridge()) throw new Error('Notification view changed');
      const rows = await computers!.notificationDevices!();
      if (computers !== getMobileComputersBridge()) throw new Error('Notification account changed');
      return rows.map(({ id, name }) => ({ deviceId: id, deviceName: name }));
    },
  });
  const inventory: readonly NotificationDevice[] = privatePhone ? (hasRoster ? roster.data ?? [] : [])
    : typeof devices === 'string' ? [{ deviceId: devices }] : devices;
  const mobile = detectMobileEmbed();
  const deviceOwners = new Map<string, string | null>();
  if (phoneDeviceId) deviceOwners.set(phoneDeviceId, mobileNativeRuntimeEmployeeId());
  for (const { deviceId, employeeId } of inventory) {
    // Every accessible computer is read on its own e2e connection; one failing never hides the others.
    // New Chat uses agent:<employee> as a presentation fallback before a
    // phone has a computer. Only the native bridge can name the local device.
    if (mobile && deviceId?.startsWith('agent:')) continue;
    if (deviceId) deviceOwners.set(deviceId, employeeId || deviceOwners.get(deviceId) || null);
  }
  const deviceIds = [...deviceOwners.keys()].sort();
  const nativeAttention = useSyncExternalStore(subscribeToBridge, hasNativeNotificationAttention, () => false);
  const deviceScopes = deviceIds.map(deviceId => ({ deviceId, employeeId: deviceOwners.get(deviceId) ?? null }));
  const enabled = !paused && Boolean(account && deviceIds.length);
  const scope = JSON.stringify(account);
  const inventoryScope = JSON.stringify([account, deviceScopes]);
  const connectedFrames = useRef(new Map<string, AttentionFrame>());
  const lifecycleKey = useSessionStreamingStore(state => JSON.stringify(
    Object.entries(state.activeSessions)
      .filter(([, row]) => row.deviceId ? deviceIds.includes(row.deviceId) : deviceIds.length === 1)
      .map(([sessionId, row]) => [sessionId, row.deviceId || deviceIds[0], row.status, row.executionStatus])
      .sort(([left], [right]) => (left ?? '').localeCompare(right ?? ''))
  ));
  const targetsKey = useSessionStreamingStore(state => JSON.stringify(
    Object.entries(state.activeSessions)
      .filter(([, row]) => (row.deviceId ? deviceIds.includes(row.deviceId) : deviceIds.length === 1) &&
        (row.hasPendingApproval || row.awaitingUserMessage ||
          row.pausedAction?.status === 'pending'))
      .map(([sessionId, row]) => ({ sessionId, employeeId: row.employeeId,
        deviceId: row.deviceId || deviceIds[0],
        requestId: row.pausedAction?.id,
        hasPendingApproval: row.hasPendingApproval === true,
        awaitingUserMessage: row.awaitingUserMessage === true }))
      .sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  ));
  const targets: Array<{ sessionId: string; employeeId?: string; deviceId: string }> = JSON.parse(targetsKey);
  // One read per computer: each shows its requests as soon as it answers, and an
  // unreachable computer only marks the list incomplete instead of holding it back.
  const queryClient = useQueryClient();
  // Rows no unverified read may bring back; filled in below, read when a read falls back.
  const settledRef = useRef<(row: OversightItem) => boolean>(() => false);
  const queries = useQueries({
    queries: deviceScopes.map(({ deviceId, employeeId }) => ({
      queryKey: ['notification-action-count', account, deviceId, employeeId],
      // A live feed supplies the first count and inventory. Use a snapshot when
      // it reports pending cards, fails to start, or the device lacks this feed.
      enabled: enabled && (!live || (nativeAttention && deviceId !== phoneDeviceId)),
      retry: false,
      // A second request in a pending session changes its pausedAction id, which is
      // part of targetsKey, so the stream drives that reconciliation too.
      refetchInterval: enabled && live && nativeAttention && deviceId !== phoneDeviceId ? LEGACY_ATTENTION_RECONCILE_MS : false as const,
      queryFn: ({ signal, queryKey }: { signal: AbortSignal; queryKey: readonly unknown[] }) =>
        readDeviceInventory(deviceId, targets.filter(target => target.deviceId === deviceId), signal,
          queryClient.getQueryData<DeviceInventory>(queryKey), row => settledRef.current(row),
          live ? connectedFrames.current.get(JSON.stringify([inventoryScope, deviceId])) : undefined,
          rows => {
            if (signal.aborted) return;
            const current = queryClient.getQueryData<DeviceInventory>(queryKey);
            if (!hasCards(current) || (current?.snapshotStarted === rows.snapshotStarted &&
                rows.snapshotStarted !== undefined && !current?.items.length && rows.items.length)) {
              queryClient.setQueryData<DeviceInventory>(queryKey, rows);
            }
          }),
    })),
  });
  const currentQueries = new Map(deviceScopes.map(({ deviceId, employeeId }, index) =>
    [deviceId, { employeeId, query: queries[index] }] as const));
  const queriesRef = useRef({ scope, enabled, devices: currentQueries });
  queriesRef.current = { scope, enabled, devices: currentQueries };
  const loaded = queries.flatMap(result => result.data ? [result.data] : []);
  const data = loaded.length ? {
    items: loaded.flatMap(rows => rows.items),
    todoChats: loaded.flatMap(rows => rows.todoChats),
    reviewChats: loaded.flatMap(rows => rows.reviewChats),
    waitingChats: loaded.flatMap(rows => rows.waitingChats),
  } : undefined;
  const dataUpdatedKey = JSON.stringify(queries.map((result, index) => [deviceScopes[index]?.deviceId, result.dataUpdatedAt]));
  const refresh = useCallback(async (options?: { cancelRefetch?: boolean }) => {
    if (!queriesRef.current.enabled) return;
    await Promise.all([...queriesRef.current.devices.values()].map(({ query }) => query.refetch(options)));
  }, []);
  // Native session repair can invalidate a signed read before it settles. Keep
  // one readiness signal per device until we know whether that read succeeded.
  const flushBridgeReads = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!live || !enabled || !nativeAttention) return;
    const pending = new Set<string>();
    const retrying = new Set<string>();
    const lastRetry = new Map<string, number>();
    const flush = () => {
      const now = performance.now();
      for (const deviceId of pending) {
        const query = queriesRef.current.devices.get(deviceId)?.query;
        if (query?.isFetching) continue;
        pending.delete(deviceId);
        if (!query || !(query.data?.snapshotUnavailable || query.data?.approvalReadFailed || query.isError)) continue;
        if (now - (lastRetry.get(deviceId) ?? -Infinity) < LIFECYCLE_REFRESH_MS) continue;
        lastRetry.set(deviceId, now);
        // A retry may itself request session material. Never chain retries.
        retrying.add(deviceId);
        const done = () => retrying.delete(deviceId);
        void Promise.resolve(query.refetch({ cancelRefetch: false })).then(done, done);
      }
    };
    flushBridgeReads.current = flush;
    const unsubscribe = subscribeToBridge(event => {
      const detail = (event as CustomEvent<{
        ready?: boolean; deviceId?: string; source?: string; reason?: string;
      }>).detail;
      // Bare runtime updates also fire on every navigation retry. Only bridge
      // readiness, restored auth material or successful repair can unblock reads.
      if (detail?.ready === false ||
          detail?.source === 'webViewRuntimeFailureObserved' ||
          detail?.source === 'remoteSessionRepairDeferred') return;
      const ready = event.type === 'aglitMobileBridgeReady' || detail?.ready === true ||
        detail?.reason === 'initial-auth-material-injected' ||
        detail?.reason === 'access-token-updated' ||
        detail?.reason === 'user-email-updated' ||
        detail?.reason?.startsWith('bootstrap-restore-') ||
        detail?.reason === 'bootstrap-refresh-server-public-key' ||
        detail?.source === 'native-session-material' ||
        detail?.source === 'remoteSessionWebRepairSucceeded' ||
        detail?.source === 'remoteSessionNativeRepairSucceeded';
      if (!ready) return;
      for (const deviceId of queriesRef.current.devices.keys()) {
        if (detail?.deviceId != null && detail.deviceId !== deviceId) continue;
        if (!retrying.has(deviceId)) pending.add(deviceId);
      }
      flush();
    });
    return () => {
      flushBridgeReads.current = null;
      unsubscribe();
    };
  }, [live, enabled, nativeAttention, inventoryScope]);
  // Track every computer even when a different computer is still loading.
  const fetchingKey = queries.map(query => query.isFetching ? '1' : '0').join('');
  useEffect(() => { flushBridgeReads.current?.(); }, [fetchingKey]);
  const refreshTimers = useRef(new Map<string, {
    due: number;
    timer: ReturnType<typeof setTimeout>;
    restart: boolean;
  }>());
  const scheduleRefresh = useCallback((deviceId: string, delayMs: number, restart = false) => {
    const { scope: scheduledScope, devices } = queriesRef.current;
    const target = devices.get(deviceId);
    if (!target) return;
    const scheduledEmployeeId = target.employeeId;
    const due = Date.now() + delayMs;
    const existing = refreshTimers.current.get(deviceId);
    // A live change can supersede an in-flight snapshot. Keep that intent when
    // a lifecycle event has already scheduled an earlier read of this device.
    if (existing && existing.due <= due) {
      existing.restart ||= restart;
      return;
    }
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      const scheduled = refreshTimers.current.get(deviceId);
      refreshTimers.current.delete(deviceId);
      const current = queriesRef.current;
      const device = current.devices.get(deviceId);
      if (scheduled && current.enabled && current.scope === scheduledScope && device && device.employeeId === scheduledEmployeeId) {
        void device.query.refetch({ cancelRefetch: scheduled.restart });
      }
    }, delayMs);
    refreshTimers.current.set(deviceId, { due, timer, restart: restart || existing?.restart === true });
  }, []);
  const previousChanges = useRef({ scope, targetsKey, lifecycleKey });
  useEffect(() => {
    const previous = previousChanges.current;
    previousChanges.current = { scope, targetsKey, lifecycleKey };
    if (!enabled || previous.scope !== scope) return;
    const oldTargets = JSON.parse(previous.targetsKey) as typeof targets;
    const newTargets = JSON.parse(targetsKey) as typeof targets;
    type LifecycleRow = [sessionId: string, deviceId: string, status: unknown, executionStatus: unknown];
    const oldLifecycle = JSON.parse(previous.lifecycleKey) as LifecycleRow[];
    const newLifecycle = JSON.parse(lifecycleKey) as LifecycleRow[];
    for (const deviceId of queriesRef.current.devices.keys()) {
      const pendingChanged = JSON.stringify(oldTargets.filter(target => target.deviceId === deviceId)) !==
        JSON.stringify(newTargets.filter(target => target.deviceId === deviceId));
      if (pendingChanged) scheduleRefresh(deviceId, PENDING_REFRESH_MS);
      else if (!live && JSON.stringify(oldLifecycle.filter(row => row[1] === deviceId)) !==
          JSON.stringify(newLifecycle.filter(row => row[1] === deviceId))) {
        scheduleRefresh(deviceId, LIFECYCLE_REFRESH_MS);
      }
    }
  }, [enabled, live, inventoryScope, targetsKey, lifecycleKey, scheduleRefresh, scope]);
  useEffect(() => {
    const timers = refreshTimers.current;
    return () => {
      for (const { timer } of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [inventoryScope, enabled]);

  // Rows a live frame shows are no longer pending. A newer inventory replaces them.
  const [cleared, setCleared] = useState<ReadonlySet<string>>(() => new Set());
  // A computer's fresh read replaces only that computer's earlier clearing.
  const lastUpdated = useRef<Record<string, number>>({});
  useEffect(() => {
    const updated = new Set<string>();
    for (const [deviceId, at] of JSON.parse(dataUpdatedKey) as Array<[string, number]>) {
      if (lastUpdated.current[deviceId] !== at) updated.add(deviceId);
      lastUpdated.current[deviceId] = at;
    }
    if (!updated.size) return;
    setCleared(previous => {
      const next = new Set([...previous].filter(key => {
        const parsed = JSON.parse(key) as unknown[];
        return !updated.has(String(parsed[0] === 'todo' ? parsed[1] : parsed[0]));
      }));
      return next.size === previous.size ? previous : next;
    });
  }, [dataUpdatedKey]);
  useEffect(() => { setCleared(new Set()); lastUpdated.current = {}; }, [scope]);
  // A decision recorded from this window removes its request from every list and the count.
  useApprovalDecisionsVersion();
  settledRef.current = row => isApprovalDecided(row.id) || cleared.has(oversightKey(row));
  // Pushed per-computer inventories; each replaces that computer's snapshot rows.
  const [liveAttention, setLiveAttention] = useState<{
    scope: string; devices: Record<string, { employeeId: string | null; received: number; attention: DeviceAttention }>;
  }>();
  // Early per-computer counts; each yields to that computer's real rows as they land.
  const [earlyCounts, setEarlyCounts] = useState<{
    scope: string; devices: Record<string, { employeeId: string | null; count: AttentionCount }>;
  }>();
  const dataRef = useRef(data);
  dataRef.current = data;
  useEffect(() => {
    if (paused) return;
    if (!live || !enabled) {
      setLiveAttention(undefined);
      return;
    }
    setLiveAttention(previous => {
      if (previous?.scope !== scope) return undefined;
      const devices = Object.fromEntries(Object.entries(previous.devices)
        .filter(([id, entry]) => deviceOwners.get(id) === entry.employeeId));
      return Object.keys(devices).length === Object.keys(previous.devices).length ? previous : { scope, devices };
    });
    const controller = new AbortController();
    const { signal } = controller;
    // Only old peers without the projection need periodic inventory reconciliation.
    const legacyDevices = new Set<string>();
    const streamingDevices = nativeAttention ? deviceScopes.filter(device => device.deviceId === phoneDeviceId) : deviceScopes;
    // A cold Console used to authenticate the whole fleet alongside the selected
    // desktop. Limit simultaneous feed opens, never the live subscriptions.
    const selected = phoneDeviceId ?? getRemoteDeviceId();
    const pendingFeeds = [...streamingDevices].sort((a, b) =>
      Number(b.deviceId === selected) - Number(a.deviceId === selected)
    );
    const fallbackTimers = new Set<ReturnType<typeof setTimeout>>();
    const reconcile = setInterval(() => {
      for (const deviceId of legacyDevices) scheduleRefresh(deviceId, 0);
    }, LEGACY_ATTENTION_RECONCILE_MS);
    const openNext = async (): Promise<void> => {
      if (signal.aborted) return;
      const device = pendingFeeds.shift();
      if (!device) return;
      const { deviceId, employeeId } = device;
      const frameKey = JSON.stringify([inventoryScope, deviceId]);
      let opening = true;
      const release = () => {
        if (!opening) return;
        opening = false;
        void openNext();
      };
      // A slow peer gets its own fallback deadline, starting at admission.
      // It cannot hold the remaining roster behind a long auth timeout.
      const fallback = setTimeout(() => {
        fallbackTimers.delete(fallback);
        release();
        if (!signal.aborted) scheduleRefresh(deviceId, 0);
      }, SNAPSHOT_WAIT_MS);
      fallbackTimers.add(fallback);
      const cancelFallback = () => {
        if (!fallbackTimers.delete(fallback)) return false;
        clearTimeout(fallback);
        return true;
      };
      // A computer without the follow stream answers once and closes; use its plain
      // active-chat stream from then on instead of reconnecting for snapshots.
      let follows = true;
      for (let failures = 0; !signal.aborted;) {
        let lastPending: string | undefined;
        let lastFrameIncomplete = false;
        let sawFrame = false;
        try {
          const response = await notificationStream(deviceId, signal, follows ? 'follow' : 'changes');
          release();
          await followActiveSessions(response, signal, (sessions, frame) => {
            if (signal.aborted) return;
            cancelFallback();
            failures = 0;
            if (follows && !sawFrame && frame.follow !== true) {
              follows = false;
              legacyDevices.add(deviceId);
              scheduleRefresh(deviceId, 0);
            }
            sawFrame = true;
            if (follows) {
              connectedFrames.current.set(frameKey, frame);
              const attention = parseAttention(frame, deviceId);
              if (signal.aborted) return;
              const received = performance.now();
              setLiveAttention(previous => {
                const devices = previous?.scope === scope ? previous.devices : {};
                const held = devices[deviceId];
                return { scope, devices: { ...devices, [deviceId]: { employeeId,
                  received: attention.incomplete && held?.employeeId === employeeId ? held.received : received,
                  attention: mergeAttention(attention, held?.employeeId === employeeId ? held?.attention : undefined),
                } } };
              });
              // A pushed inventory is current; no earlier local clearing applies to its to-dos.
              const prefix = JSON.stringify(['todo', deviceId]).slice(0, -1) + ',';
              setCleared(previous => [...previous].some(key => key.startsWith(prefix))
                ? new Set([...previous].filter(key => !key.startsWith(prefix))) : previous);
            }
            const current = pendingTargets(sessions, frame.openTodoChats);
            const pending = new Set(current.map(targetKey));
            const resumed = new Set(sessions.filter(session =>
              session.status !== 'stopped' && session.status !== 'ended').map(session => session.sessionId));
            const data = dataRef.current;
            const gone = [
              ...(data?.items ?? []).filter(row =>
                row.deviceId === deviceId && !frame.todoAttentionIncomplete && !pending.has(targetKey(row))).map(oversightKey),
              // The device lists a stuck chat only while it is stopped; a running one is being handled.
              ...(follows ? [] : data?.todoChats ?? []).filter(row => row.deviceId === deviceId && resumed.has(row.sessionId)).map(todoKey),
            ];
            if (gone.length) setCleared(previous => gone.every(key => previous.has(key))
              ? previous : new Set([...previous, ...gone]));
            const pendingKey = pendingKeyOf(current);
            // On connect, re-read only if this computer's pending chats differ from the items held.
            const held = JSON.stringify([...new Set((data?.items ?? []).filter(row => row.deviceId === deviceId)
              .map(targetKey))].sort());
            const pendingNow = JSON.stringify([...pending].sort());
            const previousInventory = queriesRef.current.devices.get(deviceId)?.query.data;
            const recovered = follows && frame.todoAttentionIncomplete !== true && previousInventory?.incomplete &&
              (lastPending === undefined || lastFrameIncomplete);
            lastFrameIncomplete = frame.todoAttentionIncomplete === true;
            const changedWhileAway = lastPending === undefined && previousInventory &&
              pendingKeyOf(previousInventory.pending) !== pendingKey;
            if (recovered || changedWhileAway || (lastPending === undefined ? held !== pendingNow : pendingKey !== lastPending))
              scheduleRefresh(deviceId, PENDING_REFRESH_MS, true);
            lastPending = pendingKey;
          }, count => {
            if (signal.aborted) return;
            setEarlyCounts(previous => ({ scope, devices: {
              ...(previous?.scope === scope ? previous.devices : {}), [deviceId]: { employeeId, count },
            } }));
          });
          if (!sawFrame) failures++;
        } catch {
          failures++;
        }
        if (signal.aborted) return;
        const lostFeed = connectedFrames.current.delete(frameKey);
        release();
        if (cancelFallback() || lostFeed) scheduleRefresh(deviceId, 0, true);
        // Reconnect promptly after a normal close; back off while a computer is unreachable.
        const delayMs = Math.max(deviceCooldownRemaining(deviceId),
          failures ? Math.min(30_000, 1_000 * 2 ** Math.min(failures, 5)) : 1_000);
        await new Promise<void>(resolve => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, delayMs);
          signal.addEventListener('abort', finish, { once: true });
        });
      }
    };
    void openNext();
    void openNext();
    return () => {
      controller.abort();
      for (const { deviceId } of streamingDevices) connectedFrames.current.delete(JSON.stringify([inventoryScope, deviceId]));
      for (const timer of fallbackTimers) clearTimeout(timer);
      clearInterval(reconcile);
    };
  }, [live, paused, enabled, inventoryScope, nativeAttention, phoneDeviceId, scope, scheduleRefresh]);

  const items = (data?.items ?? []).filter(row => !cleared.has(oversightKey(row)) && !isApprovalDecided(row.id));
  const pushedByDevice = new Map(live && liveAttention?.scope === scope
    ? deviceScopes.flatMap(({ deviceId, employeeId }) => {
      const entry = liveAttention.devices[deviceId];
      // A disconnected stream may leave a last-known inventory on screen. A
      // successful later snapshot, even an empty one, replaces those rows.
      const snapshot = currentQueries.get(deviceId)?.query.data?.snapshotStarted;
      if (entry && snapshot !== undefined && snapshot > entry.received) return [];
      return entry?.employeeId === employeeId ? [[deviceId, entry.attention] as const] : [];
    }) : []);
  // Use only the time of a device response in this account and employee
  // scope. Repainting retained cards or a failed refetch is not a heartbeat.
  const lastContact = new Map<string, number>();
  for (const { deviceId, employeeId } of deviceScopes) {
    const frame = live && liveAttention?.scope === scope ? liveAttention.devices[deviceId] : undefined;
    const snapshot = currentQueries.get(deviceId)?.query.data?.snapshotStarted;
    const received = frame?.employeeId === employeeId ? frame.received : undefined;
    if (snapshot !== undefined || received !== undefined)
      lastContact.set(deviceId, Math.max(snapshot ?? 0, received ?? 0));
  }
  const deviceNames = new Map(inventory.map(device => [device.deviceId, device.deviceName?.trim()]));
  const failedChecks = deviceScopes.flatMap(({ deviceId }, index) => {
    const query = queries[index];
    const live = pushedByDevice.get(deviceId);
    if (!query.isError && !query.data?.incomplete && !live?.incomplete) return [];
    return [{
      deviceId,
      name: deviceNames.get(deviceId) || (deviceId === phoneDeviceId ? 'this phone' : `computer ${deviceId.slice(0, 8)}`),
      unavailable: !live && (query.isError || query.data?.snapshotUnavailable === true),
      status: !live && !query.isError ? query.data?.snapshotStatus : undefined,
    }];
  });
  // On a cold phone the first signed requests can time out together. Give
  // each missed computer one more turn while the panel is visible. Stagger
  // them and leave the bridge free for the card the user is reading.
  // A successful employee snapshot can still have missed individual requests.
  // Use the same single retry budget for both, never retry a denied snapshot.
  const missed = JSON.stringify(failedChecks.filter(check => {
    if (check.deviceId === phoneDeviceId && !privatePhone) return false;
    const query = currentQueries.get(check.deviceId)?.query;
    if (!query || query.isFetching) return false;
    return check.unavailable ? transientReadFailure(check.status) : query.data?.retryableApprovalFailure;
  }).map(check => check.deviceId));
  const retried = useRef(new Set<string>());
  useEffect(() => { retried.current.clear(); }, [panelOpen, inventoryScope]);
  useEffect(() => {
    if (!panelOpen || !enabled || (!nativeAttention && !privatePhone)) return;
    const timers = (JSON.parse(missed) as string[]).filter(id => !retried.current.has(id))
      .map((id, index) => setTimeout(() => {
        const current = queriesRef.current;
        const query = current.devices.get(id)?.query;
        if (!current.enabled || current.scope !== scope || !query || document.hidden ||
            query.isFetching || (!query.isError && !query.data?.snapshotUnavailable &&
              !query.data?.retryableApprovalFailure)) return;
        retried.current.add(id);
        void query.refetch({ cancelRefetch: false });
      }, 2500 + index * 1000));
    return () => { for (const timer of timers) clearTimeout(timer); };
  }, [panelOpen, enabled, nativeAttention, privatePhone, inventoryScope, scope, missed]);
  const pushed = [...pushedByDevice.values()];
  const isPushed = (row: { deviceId: string }) => pushedByDevice.has(row.deviceId);
  const chatsWithInput = new Set(items
    .map(row => JSON.stringify([row.deviceId, row.employeeId, row.sessionId])));
  const todoChats = [
    ...(data?.todoChats ?? []).filter(row => !isPushed(row)),
    ...pushed.flatMap(rows => rows.openTodoChats)
      .filter(row => !chatsWithInput.has(JSON.stringify([row.deviceId, row.employeeId, row.sessionId]))),
  ].filter(row => !cleared.has(todoKey(row)));
  const reviewChats = [...(data?.reviewChats ?? []).filter(row => !isPushed(row)), ...pushed.flatMap(rows => rows.reviewChats)];
  const waitingChats = [...(data?.waitingChats ?? []).filter(row => !isPushed(row)), ...pushed.flatMap(rows => rows.waitingChats)];
  // Until a computer's rows land, its early count stands in for them in the badge.
  const loadedDevices = new Set(queries.flatMap((result, index) =>
    result.data && (!result.data.snapshotUnavailable || hasCards(result.data)) ? [deviceScopes[index]?.deviceId] : []));
  const pendingCount = live && earlyCounts?.scope === scope
    ? deviceScopes.reduce((total, { deviceId, employeeId }) => {
      const entry = earlyCounts.devices[deviceId];
      if (!entry || entry.employeeId !== employeeId) return total;
      const rowsLoaded = loadedDevices.has(deviceId) || pushedByDevice.has(deviceId);
      return total + (loadedDevices.has(deviceId) ? 0 : entry.count.requests) +
        (rowsLoaded ? 0 : entry.count.todos + entry.count.reviews);
    }, 0) : 0;
  const hasCount = ({ deviceId, employeeId }: typeof deviceScopes[number]) =>
    loadedDevices.has(deviceId) || pushedByDevice.has(deviceId) ||
    (live && earlyCounts?.scope === scope && earlyCounts.devices[deviceId]?.employeeId === employeeId);
  return {
    items,
    reviewChats,
    waitingChats,
    todoChats,
    pendingCount,
    lastContact,
    privatePhone: Boolean(privatePhone),
    phoneOnly: Boolean(privatePhone && computers?.listRemote && !hasRoster),
    rosterNotice: hasRoster && roster.isError ? 'Couldn’t refresh your team computers.' : '',
    hasConfirmedCount: (!hasRoster || roster.isSuccess) && deviceScopes.length > 0 && deviceScopes.every(hasCount),
    incomplete: failedChecks.length > 0 || (hasRoster && roster.isError),
    failedChecks,
    retryFailedChecks: () => {
      if (!paused && hasRoster && roster.isError) void roster.refetch();
      const current = queriesRef.current;
      if (!current.enabled || current.scope !== scope) return;
      for (const { deviceId } of failedChecks) {
        const query = current.devices.get(deviceId)?.query;
        if (query && !query.isFetching) void query.refetch({ cancelRefetch: false });
      }
    },
    loading: (hasRoster && roster.isFetching) || queries.some((query, index) => query.isFetching ||
      (live && enabled && query.isPending && !hasCount(deviceScopes[index]!))),
    hasDevices: deviceIds.length > 0,
    refresh,
    scope,
  };
}
