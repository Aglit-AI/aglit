import { readChatStarMetadata } from './chatStarMetadata';
import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { isMobileNativeRuntimeView, mobileNativeRuntimeDeviceId } from '../api/private-native-runtime';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { P1ChatConversationSummary, P1ChatConversation } from '@aglit-ai/types';
import { getRemotePublicApiAuthHeaders } from '../config/api';
import { getRuntimeAPI } from '../api/runtime-api';
import { useAuth } from './useAuth';
import { isRemoteBrowserContext } from '../config/app-execution-context';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';

type Ref = Omit<components['schemas']['PublicApiChatStarChoice'], 'starred'>;
type Choice = Ref & { starred: boolean; changedAt?: number };
type DeviceScope = Pick<Ref, 'deviceId' | 'employeeId'>;
type StarRead = {
  choices: Choice[];
  deviceChoices: Choice[];
  failedDevices: Set<string>;
  deniedDevices: Set<string>;
  legacyFailed: boolean;
};
export const chatStarIdentity = (ref: Ref): string =>
  JSON.stringify([ref.deviceId, ref.employeeId, ref.sessionId]);
// A chat is one employee session; its star belongs to the device that owns it.
export const chatStarChatKey = (ref: Pick<Ref, 'employeeId' | 'sessionId'>): string =>
  JSON.stringify([ref.employeeId, ref.sessionId]);

const ownChatDeviceId = (summary: P1ChatConversationSummary): string | undefined => {
  const context = summary.sessionContext as Record<string, unknown> | undefined;
  const candidates = [context?.deviceId, (summary as { deviceId?: unknown }).deviceId];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
};

// Every surface (header, Recent row, Starred row) must resolve the same chat to
// the same star. Use the chat's own device; only when the summary does not say
// which device owns it, reuse the device of a saved star for this exact chat,
// and fall back to the selected device last.
export const resolveChatStarRef = (
  summary: P1ChatConversationSummary,
  fallback: { deviceId?: string | null },
  choices?: Choice[]
): Ref | null => {
  if (!summary.employeeId || !summary.id) return null;
  const chatKey = chatStarChatKey({ employeeId: summary.employeeId, sessionId: summary.id });
  const deviceId =
    ownChatDeviceId(summary) ??
    choices?.find(choice => chatStarChatKey(choice) === chatKey)?.deviceId ??
    fallback.deviceId;
  return deviceId ? { deviceId, employeeId: summary.employeeId, sessionId: summary.id } : null;
};

// Older clients saved some stars under the selected device instead of the chat's
// own device. Match the exact star first, then any star for the same chat, and
// let the newest change win so every surface agrees.
export const findChatStarChoice = (ref: Ref, choices: Choice[]): Choice | undefined => {
  const identity = chatStarIdentity(ref);
  const chatKey = chatStarChatKey(ref);
  let best: Choice | undefined;
  for (const choice of choices) {
    if (chatStarChatKey(choice) !== chatKey) continue;
    if (!best) {
      best = choice;
      continue;
    }
    const delta = (choice.changedAt ?? 0) - (best.changedAt ?? 0);
    if (delta > 0 || (delta === 0 && chatStarIdentity(choice) === identity)) best = choice;
  }
  return best;
};

// One slow or offline device must not hold every star surface for 20+ seconds.
const STAR_READ_TIMEOUT_MS = 8_000;
function withStarTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Object.assign(new Error('Star read timed out'), { status: 408 })),
      STAR_READ_TIMEOUT_MS
    );
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
export const isChatStarred = (
  summary: P1ChatConversationSummary,
  ref: Ref | null,
  choices: Choice[]
): boolean => {
  if (!ref) return false;
  const choice = findChatStarChoice(ref, choices);
  if (choice) return choice.starred;
  return (summary.sessionContext as Record<string, unknown> | undefined)?.defaultStarred === true;
};

const client = createPublicApiClient({
  baseUrl: typeof window === 'undefined' ? '' : resolvePublicAccountOrigin(window.location.origin),
  credentials: 'include',
  resolveHeaders: () => getRemotePublicApiAuthHeaders(),
});
const nativeStarsKey = (deviceId: string) => `aglit.native.chat-stars:${deviceId}`;
function readNativeStarChoices(deviceId: string): Choice[] {
  const value: unknown = JSON.parse(localStorage.getItem(nativeStarsKey(deviceId)) ?? '[]');
  if (!Array.isArray(value) || value.length > 1000 || value.some(choice =>
    !choice || typeof choice !== 'object' || Array.isArray(choice) ||
    Object.keys(choice).some(key => !['deviceId', 'employeeId', 'sessionId', 'starred'].includes(key)) ||
    choice.deviceId !== deviceId || typeof choice.employeeId !== 'string' || !choice.employeeId ||
    choice.employeeId.length > 256 || typeof choice.sessionId !== 'string' || !choice.sessionId ||
    choice.sessionId.length > 256 || typeof choice.starred !== 'boolean'
  )) throw new Error('Invalid local star preferences');
  return value as Choice[];
}
const STARS_CHANGED = 'aglit-chat-stars-changed';
const ACKNOWLEDGED_CHOICE_GRACE_MS = 10_000;
const noPendingStars: ReadonlyMap<string, Choice> = new Map();
const pendingStarsByAccount = new Map<string, ReadonlyMap<string, Choice>>();
const pendingStarListeners = new Set<() => void>();
const subscribePendingStars = (listener: () => void) => {
  pendingStarListeners.add(listener);
  return () => { pendingStarListeners.delete(listener); };
};
const readPendingStars = (accountKey: string) => pendingStarsByAccount.get(accountKey) ?? noPendingStars;
const setPendingStar = (accountKey: string, key: string, choice?: Choice) => {
  const next = new Map(readPendingStars(accountKey));
  if (choice) next.set(key, choice);
  else next.delete(key);
  if (next.size) pendingStarsByAccount.set(accountKey, next);
  else pendingStarsByAccount.delete(accountKey);
  for (const listener of pendingStarListeners) listener();
};
// Every chat header and the recent-chats panel mount this hook, and each mount,
// focus and visibility change used to read the list again. Share one read per
// account and reuse it briefly; local star changes clear it via STARS_CHANGED.
const SHARED_READ_REUSE_MS = 30_000;
type SharedStarRead = { at: number; promise: Promise<StarRead>; snapshot?: StarRead; retry?: boolean };
const sharedReads = new Map<string, SharedStarRead>();
const STAR_SNAPSHOT_REUSE_MS = 5 * 60_000;
type StarSourceRead = { at: number; choices: Choice[] };
const LEGACY_STAR_FAILURE_REUSE_MS = 60_000;
const legacyReads = new Map<string, { expiresAt: number; promise: Promise<Choice[]> }>();
const legacySnapshots = new Map<string, StarSourceRead>();
const targetSnapshots = new Map<string, StarSourceRead>();
const deniedTargetReads = new Set<string>();
const deviceScopeKey = (target: DeviceScope) => JSON.stringify([target.deviceId, target.employeeId]);
const targetReadKey = (accountKey: string, target: DeviceScope) =>
  JSON.stringify([accountKey, target.deviceId, target.employeeId]);
const readStarSnapshot = (cache: Map<string, StarSourceRead>, key: string, freshOnly = false) => {
  const entry = cache.get(key);
  return entry && (!freshOnly || Date.now() - entry.at < STAR_SNAPSHOT_REUSE_MS)
    ? entry.choices : undefined;
};
const canRetainStarSnapshot = (error: unknown) => {
  const status = (error as { status?: number } | null)?.status;
  return !status || status === 408 || status === 429 || status >= 500;
};
// Each open chat card asks about its own chat, but they share a handful of device/employee
// lists. Read each list once per account and filter per chat, instead of one device round
// trip per card (18 open cards issued 15+ reads on every employee switch).
const targetReads = new Map<string, { at: number; promise: Promise<Choice[]> }>();

function readTargetStarChoices(accountKey: string, target: DeviceScope): Promise<Choice[]> {
  const key = targetReadKey(accountKey, target);
  const now = Date.now();
  for (const [entryKey, entry] of targetReads) {
    if (now - entry.at >= SHARED_READ_REUSE_MS) targetReads.delete(entryKey);
  }
  const cached = targetReads.get(key);
  if (cached) return cached.promise;
  const promise = (async () => {
    const runtime = getRuntimeAPI();
    const choices: Choice[] = [];
    let after: string | undefined;
    do {
      const page = await withStarTimeout(runtime.listDeviceChatStars({ ...target, after }));
      choices.push(...page.choices);
      if (page.nextCursor === after && after !== undefined) throw new Error('Invalid star cursor');
      after = page.nextCursor;
    } while (after);
    return choices;
  })();
  const entry = { at: now, promise };
  targetReads.set(key, entry);
  promise.then(choices => {
    if (targetReads.get(key) !== entry) return;
    deniedTargetReads.delete(key);
    targetSnapshots.set(key, { at: Date.now(), choices });
  }, error => {
    if (targetReads.get(key) !== entry) return;
    targetReads.delete(key);
    if (!canRetainStarSnapshot(error)) targetSnapshots.delete(key);
    const status = (error as { status?: number } | null)?.status;
    if (status === 401 || status === 403) deniedTargetReads.add(key);
  });
  return promise;
}
// A failed read keeps the stars already shown and retries on this schedule.
const STAR_READ_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];

function readLegacyStarSource(viewerEmail: string): Promise<Choice[]> {
  if (!viewerEmail) return Promise.resolve([]);
  const now = Date.now();
  for (const [email, entry] of legacyReads) {
    if (now >= entry.expiresAt) legacyReads.delete(email);
  }
  const cached = legacyReads.get(viewerEmail);
  if (cached) return cached.promise;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  const promise = client.invoke('/users/me/chat-stars', {}, { signal: controller.signal })
    .then(response => {
      if (!('choices' in response) || response.viewerEmail !== viewerEmail) {
        throw Object.assign(new Error('Invalid account star response'), { status: 403 });
      }
      return response.choices;
    })
    .finally(() => clearTimeout(timeout));
  const entry = { expiresAt: now + SHARED_READ_REUSE_MS, promise };
  legacyReads.set(viewerEmail, entry);
  promise.then(choices => {
    if (legacyReads.get(viewerEmail) === entry) legacySnapshots.set(viewerEmail, { at: Date.now(), choices });
  }, error => {
    if (legacyReads.get(viewerEmail) !== entry) return;
    if (canRetainStarSnapshot(error)) {
      entry.expiresAt = Date.now() + LEGACY_STAR_FAILURE_REUSE_MS;
    } else {
      legacyReads.delete(viewerEmail);
      legacySnapshots.delete(viewerEmail);
    }
  });
  return promise;
}

export function readLegacyStarChoices(viewerEmail: string): Promise<Choice[]> {
  return readLegacyStarSource(viewerEmail).catch(() => readStarSnapshot(legacySnapshots, viewerEmail) ?? []);
}

function cachedRemoteStarChoices(accountKey: string, targets: DeviceScope[], viewerEmail: string, chatId?: string) {
  const targetKeys = new Set(targets.filter(target => !deniedTargetReads.has(targetReadKey(accountKey, target))).map(deviceScopeKey));
  const legacy = readStarSnapshot(legacySnapshots, viewerEmail, true);
  const sources = targets.map(target => readStarSnapshot(targetSnapshots, targetReadKey(accountKey, target), true));
  if (!legacy && !sources.some(Boolean)) return undefined;
  const choices = new Map<string, Choice>();
  for (const choice of [...(legacy ?? []), ...sources.flatMap(source => source ?? [])]) {
    if (targetKeys.has(deviceScopeKey(choice)) && (!chatId || choice.sessionId === chatId)) {
      choices.set(chatStarIdentity(choice), choice);
    }
  }
  return [...choices.values()];
}

function readRemoteStarChoices(accountKey: string, targetKey: string, viewerEmail: string, chatId?: string, retryFailed = false): Promise<StarRead> {
  const cacheKey = JSON.stringify([accountKey, targetKey, chatId]);
  for (const [key, entry] of sharedReads) {
    if (Date.now() - entry.at >= STAR_SNAPSHOT_REUSE_MS) sharedReads.delete(key);
  }
  const cached = sharedReads.get(cacheKey);
  if (cached && !cached.retry && Date.now() - cached.at < SHARED_READ_REUSE_MS) return cached.promise;
  const retry = retryFailed && cached?.retry ? cached.snapshot : undefined;
  const promise = (async () => {
    const targets = JSON.parse(targetKey) as DeviceScope[];
    const legacy = (targets.length && (!retry || retry.legacyFailed)
      ? readLegacyStarSource(viewerEmail)
      : Promise.resolve(readStarSnapshot(legacySnapshots, viewerEmail) ?? [])).then(
      choices => ({ choices, failed: false }),
      error => {
        console.warn('[ChatStars] Account star read failed', {
          status: (error as { status?: unknown } | null)?.status,
          reason: error instanceof Error ? error.message : String(error),
        });
        return { choices: readStarSnapshot(legacySnapshots, viewerEmail) ?? [], failed: true };
      }
    );
    const runtime = getRuntimeAPI();
    const deviceChoices: Choice[] = [];
    const readable = new Set<string>();
    const deniedDevices = new Set<string>();
    const failedDevices = new Set<string>();
    for (let offset = 0; offset < targets.length; offset += 4) {
      await Promise.all(targets.slice(offset, offset + 4).map(async target => {
        const key = deviceScopeKey(target);
        const sourceKey = targetReadKey(accountKey, target);
        if (retry && !retry.failedDevices.has(key)) {
          if (retry.deniedDevices.has(key) || (!chatId && deniedTargetReads.has(sourceKey))) {
            deniedDevices.add(key);
          } else {
            deviceChoices.push(...retry.deviceChoices.filter(choice => deviceScopeKey(choice) === key));
          }
          return;
        }
        try {
          let choices: Choice[];
          try {
            choices = await readTargetStarChoices(accountKey, target);
          } catch (error) {
            // A viewer of one shared chat may lack employee-wide history access; that
            // chat's own star stays readable through the per-chat check.
            if (!chatId || (error as { status?: unknown } | null)?.status !== 403) throw error;
            choices = (await withStarTimeout(runtime.listDeviceChatStars({ ...target, chatId }))).choices;
          }
          deviceChoices.push(...(chatId ? choices.filter(choice => choice.sessionId === chatId) : choices));
          readable.add(deviceScopeKey(target));
        } catch (error) {
          // A device on an older app has no star endpoint and answers 404
          // ("Conversation not found"). It has no device stars to read, so
          // that is not a failed load; the account-level stars still apply.
          const status = (error as { status?: unknown } | null)?.status;
          if (status === 404) return;
          console.warn('[ChatStars] Device star read failed', {
            deviceId: target.deviceId,
            employeeId: target.employeeId,
            chatId,
            status,
            reason: error instanceof Error ? error.message : String(error),
          });
          if (status === 401 || status === 403) {
            deniedDevices.add(key);
          } else {
            failedDevices.add(key);
            if (deniedTargetReads.has(sourceKey)) {
              deniedDevices.add(key);
            } else if (canRetainStarSnapshot(error)) {
              const choices = readStarSnapshot(targetSnapshots, sourceKey) ?? [];
              deviceChoices.push(...(chatId ? choices.filter(choice => choice.sessionId === chatId) : choices));
            }
          }
        }
      }));
    }
    const permittedTargets = new Set(targets.map(deviceScopeKey));
    const legacyResult = await legacy;
    const legacyChoices = legacyResult.choices.filter(choice =>
      permittedTargets.has(deviceScopeKey(choice)) && !deniedDevices.has(deviceScopeKey(choice)) &&
      (!chatId || choice.sessionId === chatId));
    const merged = new Map(deviceChoices.map(choice => [chatStarIdentity(choice), choice]));
    const missing = legacyChoices.filter(choice => !merged.has(chatStarIdentity(choice)));
    for (const choice of missing) merged.set(chatStarIdentity(choice), choice);
    await Promise.all(missing.filter(choice => !legacyResult.failed && readable.has(deviceScopeKey(choice))).slice(0, 4).map(async choice => {
      const { deviceId, employeeId, sessionId, starred } = choice;
      try {
        const saved = await runtime.setDeviceChatStar({ deviceId, employeeId, chatId: sessionId, starred, importViewerEmail: viewerEmail });
        merged.set(chatStarIdentity(saved), saved);
      } catch {}
    }));
    return { choices: [...merged.values()], deviceChoices, failedDevices, deniedDevices, legacyFailed: legacyResult.failed };
  })();
  const entry: SharedStarRead = { at: Date.now(), promise, snapshot: cached?.snapshot };
  sharedReads.set(cacheKey, entry);
  // A device that timed out or was briefly unreachable must not pin the
  // partial result for the whole reuse window; the hook retries it.
  promise.then(read => {
    entry.snapshot = read;
    return Boolean(read.failedDevices.size || read.legacyFailed);
  }, () => true).then(drop => {
    if (drop && sharedReads.get(cacheKey) === entry) entry.retry = true;
  });
  return promise;
}

export function useChatStars(
  enabled: boolean,
  summaries: P1ChatConversationSummary[],
  scope: { deviceId?: string | null; employeeId?: string | null; sessionId?: string | null },
  hydrateMissing = true
) {
  const { user } = useAuth();
  const remoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  // Hosted web/mobile deliberately has no desktop useAuth user. This key only
  // isolates client state; the preference API authenticates the actual user.
  // Require the authenticated bootstrap email, never a generic display label.
  const remoteEmail = remoteAccountLabel?.trim().toLowerCase() || '';
  const viewerEmail = isRemoteBrowserContext() ? remoteEmail : user?.email?.trim().toLowerCase() || '';
  const nativeDeviceId = isMobileNativeRuntimeView() ? mobileNativeRuntimeDeviceId() : null;
  const localDeviceId = nativeDeviceId && (!scope.deviceId || scope.deviceId === nativeDeviceId)
    ? nativeDeviceId : null;
  const accountKey = localDeviceId ? `native:${localDeviceId}` : isRemoteBrowserContext()
    ? remoteEmail.includes('@')
      ? `remote:${remoteEmail}`
      : ''
    : user?.id || '';
  const targetKey = useMemo(() => {
    const targets = new Map<string, DeviceScope>();
    const add = (deviceId: string, employeeId: string) =>
      targets.set(JSON.stringify([deviceId, employeeId]), { deviceId, employeeId });
    if (scope.deviceId && scope.employeeId) add(scope.deviceId, scope.employeeId);
    for (const summary of summaries) {
      const ref = resolveChatStarRef(summary, scope);
      if (ref) add(ref.deviceId, ref.employeeId);
    }
    return JSON.stringify([...targets.entries()].sort(([left], [right]) => left.localeCompare(right))
      .map(([, target]) => target));
  }, [scope.deviceId, scope.employeeId, summaries]);
  const snapshotChoices = enabled && accountKey && !localDeviceId
    ? cachedRemoteStarChoices(accountKey, JSON.parse(targetKey) as DeviceScope[], viewerEmail, scope.sessionId ?? undefined)
    : undefined;
  const [state, setState] = useState<{ accountKey: string; choices: Choice[]; ready: boolean }>({
    accountKey: '',
    choices: [],
    ready: false,
  });
  const [hydration, setHydration] = useState<{
    accountKey: string;
    key: string;
    summaries: P1ChatConversationSummary[];
  } | null>(null);
  const pendingChoices = useSyncExternalStore(
    subscribePendingStars,
    () => readPendingStars(accountKey),
    () => noPendingStars,
  );
  const pending = useMemo(() => [...pendingChoices.keys()], [pendingChoices]);
  const [error, setError] = useState<string | null>(null);
  const [loadingAccountKey, setLoadingAccountKey] = useState<string | null>(null);
  const generation = useRef(0);
  const acknowledged = useRef(new Map<string, { choice: Choice; at: number }>());
  const accountRef = useRef(accountKey);
  accountRef.current = accountKey;
  const [hydrationRevision, setHydrationRevision] = useState(0);
  const hydrationNeedsRetry = useRef(false);
  const retryAttempt = useRef(0);
  const retryTimer = useRef<number | undefined>(undefined);
  const refresh = useCallback(async (retryFailed = false) => {
    if (!enabled || !accountKey) return;
    const epoch = ++generation.current;
    window.clearTimeout(retryTimer.current);
    setLoadingAccountKey(accountKey);
    try {
      const response = localDeviceId
        ? { choices: readNativeStarChoices(localDeviceId), failedDevices: new Set<string>(), legacyFailed: false }
        : await readRemoteStarChoices(accountKey, targetKey, viewerEmail, scope.sessionId ?? undefined, retryFailed);
      if (!('choices' in response)) throw new Error('Invalid star list response');
      if (epoch !== generation.current || accountRef.current !== accountKey) return;
      const next = new Map(response.choices.map(choice => [chatStarIdentity(choice), choice]));
      for (const [key, confirmed] of acknowledged.current) {
        if (
          next.get(key)?.starred === confirmed.choice.starred ||
          Date.now() - confirmed.at > ACKNOWLEDGED_CHOICE_GRACE_MS
        ) {
          acknowledged.current.delete(key);
        } else {
          next.set(key, confirmed.choice);
        }
      }
      setState({ accountKey, choices: [...next.values()], ready: true });
      if (hydrationNeedsRetry.current) setHydrationRevision(revision => revision + 1);
      const { failedDevices, legacyFailed } = response;
      // Stars from the sources that answered are shown. The rest retry below
      // without a notice: the user has nothing to act on. Only a read where
      // every source failed and nothing is loaded is reported.
      setError(failedDevices.size && legacyFailed && !next.size ? 'Star refresh paused.' : null);
      if (!failedDevices.size && !legacyFailed) {
        retryAttempt.current = 0;
      } else {
        // One slow or reconnecting device is usually back within seconds.
        const delay = STAR_READ_RETRY_DELAYS_MS[retryAttempt.current++];
        if (delay !== undefined) {
          retryTimer.current = window.setTimeout(() => {
            if (epoch === generation.current && accountRef.current === accountKey) void refresh(true);
          }, delay);
        }
      }
    } catch {
      if (epoch !== generation.current || accountRef.current !== accountKey) return;
      // A network blip or device reconnect must not flash an error on every
      // chat row. Keep what is loaded, retry, and report only when nothing is.
      setError(localDeviceId ? 'Local stars are unavailable.' : 'Star refresh paused.');
      const delay = STAR_READ_RETRY_DELAYS_MS[retryAttempt.current++];
      if (delay !== undefined) {
        retryTimer.current = window.setTimeout(() => {
          if (epoch === generation.current && accountRef.current === accountKey) void refresh();
        }, delay);
      }
    } finally {
      if (epoch === generation.current && accountRef.current === accountKey) setLoadingAccountKey(null);
    }
  }, [enabled, accountKey, localDeviceId, targetKey, viewerEmail, scope.sessionId]);
  useEffect(() => {
    setHydration(null);
    setError(null);
    setLoadingAccountKey(null);
    acknowledged.current.clear();
    hydrationNeedsRetry.current = false;
  }, [accountKey]);
  useEffect(() => {
    retryAttempt.current = 0;
    void refresh();
    const resume = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const timer = enabled && accountKey && hydrateMissing && !scope.sessionId
      ? window.setInterval(resume, SHARED_READ_REUSE_MS) : undefined;
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ accountKey: string; choice: Choice }>).detail;
      if (!detail || detail.accountKey !== accountKey) return;
      acknowledged.current.set(chatStarIdentity(detail.choice), {
        choice: detail.choice,
        at: Date.now(),
      });
      setState(current => {
        const loaded = current.accountKey === accountKey && current.ready;
        const cached = loaded || localDeviceId ? undefined : cachedRemoteStarChoices(
          accountKey, JSON.parse(targetKey) as DeviceScope[], viewerEmail, scope.sessionId ?? undefined
        );
        const previous = loaded ? current.choices : cached ?? [];
        return {
          accountKey,
          ready: loaded || Boolean(cached),
          choices: [
            ...previous.filter(choice => chatStarIdentity(choice) !== chatStarIdentity(detail.choice)),
            detail.choice,
          ],
        };
      });
    };
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener(STARS_CHANGED, changed);
    return () => {
      ++generation.current;
      window.clearTimeout(retryTimer.current);
      window.clearInterval(timer);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener(STARS_CHANGED, changed);
    };
  }, [accountKey, enabled, hydrateMissing, localDeviceId, scope.sessionId, targetKey, viewerEmail, refresh]);
  const currentReady = state.accountKey === accountKey && state.ready;
  const validTargets = useMemo(() => new Set((JSON.parse(targetKey) as DeviceScope[]).map(deviceScopeKey)), [targetKey]);
  const ready = enabled && Boolean(accountKey) && (currentReady || Boolean(snapshotChoices));
  const choices = useMemo(() => {
    const matchesScope = (choice: Choice) =>
      (localDeviceId ? choice.deviceId === localDeviceId : validTargets.has(deviceScopeKey(choice))) &&
      (!scope.sessionId || choice.sessionId === scope.sessionId);
    const saved = (currentReady ? state.choices : snapshotChoices ?? []).filter(matchesScope);
    if (!ready || !pendingChoices.size) return saved;
    return [
      ...saved.filter(choice => !pendingChoices.has(chatStarIdentity(choice))),
      ...[...pendingChoices.values()].filter(matchesScope),
    ];
  }, [ready, currentReady, state.choices, snapshotChoices, pendingChoices, localDeviceId, validTargets, scope.sessionId]);
  const deviceId = scope.deviceId;
  const summaryIds = useMemo(
    () =>
      new Set(
        summaries.flatMap(summary => {
          const ref = resolveChatStarRef(summary, { deviceId });
          return ref ? [chatStarChatKey(ref)] : [];
        })
      ),
    [summaries, deviceId]
  );
  // Summaries and choices get new identities on every list refresh. Key the
  // hydration on the starred chats that are actually missing so unchanged lists
  // do not re-read every starred chat.
  const missingKey = useMemo(
    () =>
      JSON.stringify(
        choices
          .filter(choice => choice.starred && !summaryIds.has(chatStarChatKey(choice)))
          .map(choice => [choice.deviceId, choice.employeeId, choice.sessionId])
          .sort()
      ),
    [choices, summaryIds]
  );
  useEffect(() => {
    if (!ready || !hydrateMissing) return;
    let cancelled = false;
    // The preference list is authorized per user; read each chat in its saved scope.
    const missing = (JSON.parse(missingKey) as Array<[string, string, string]>).map(
      ([deviceId, employeeId, sessionId]) => ({ deviceId, employeeId, sessionId })
    );
    void (async () => {
      const loaded: P1ChatConversationSummary[] = [];
      const unavailable = new Set<string>();
      // Read starred chats a few at a time instead of one after another; a slow
      // device times out and retries later instead of blocking the whole row.
      let next = 0;
      const readOne = async (choice: Ref) => {
        try {
          const response = await withStarTimeout(readChatStarMetadata(choice));
          const chat = (response.conversation ?? response.chat) as
            | (P1ChatConversation & Partial<P1ChatConversationSummary>)
            | undefined;
          if (!chat) return;
          loaded.push({
            ...chat,
            id: choice.sessionId,
            employeeId: choice.employeeId,
            messageCount: chat.messageCount ?? chat.messages?.length ?? 0,
            toolExecutionCount: chat.toolExecutionCount ?? chat.toolExecutions?.length ?? 0,
            hasErrors: chat.hasErrors ?? false,
            sessionContext: {
              ...chat.sessionContext,
              deviceId: choice.deviceId,
            },
          } as P1ChatConversationSummary);
        } catch (error) {
          if (canRetainStarSnapshot(error)) unavailable.add(chatStarIdentity(choice));
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(4, missing.length) }, async () => {
          while (!cancelled && next < missing.length) await readOne(missing[next++]!);
        })
      );
      if (!cancelled && accountRef.current === accountKey) {
        hydrationNeedsRetry.current = unavailable.size > 0;
        setHydration(current => ({
          accountKey,
          key: missingKey,
          summaries: [...loaded, ...(current?.accountKey === accountKey ? current.summaries : []).filter(summary => {
            const ref = resolveChatStarRef(summary, {});
            return ref !== null && unavailable.has(chatStarIdentity(ref));
          })],
        }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [missingKey, ready, accountKey, hydrateMissing, hydrationRevision]);
  const choicesRef = useRef(choices);
  choicesRef.current = choices;
  const saveStar = useCallback(
    async (ref: Ref, starred: boolean): Promise<boolean> => {
      if (!ready) return false;
      const key = chatStarIdentity(ref);
      if (readPendingStars(accountKey).has(key)) return false;
      setPendingStar(accountKey, key, { ...ref, starred, changedAt: Date.now() });
      setError(null);
      try {
        let response: Choice;
        if (localDeviceId) {
          if (ref.deviceId !== localDeviceId) throw new Error('Foreign local star scope');
          response = { ...ref, starred };
          const next = [...readNativeStarChoices(localDeviceId).filter(choice => chatStarIdentity(choice) !== key), response];
          localStorage.setItem(nativeStarsKey(localDeviceId), JSON.stringify(next));
        } else {
          const { deviceId, employeeId, sessionId } = ref;
          const result = await getRuntimeAPI().setDeviceChatStar({ deviceId, employeeId, chatId: sessionId, starred });
          if (!('starred' in result) || chatStarIdentity(result) !== key || result.starred !== starred) {
            throw new Error('Invalid star choice response');
          }
          response = result;
          const sourceKey = targetReadKey(accountKey, ref);
          targetReads.delete(sourceKey);
          const source = targetSnapshots.get(sourceKey);
          if (source) {
            targetSnapshots.set(sourceKey, {
              ...source,
              choices: [...source.choices.filter(choice => chatStarIdentity(choice) !== key), response],
            });
          }
          const target = deviceScopeKey(ref);
          for (const readKey of sharedReads.keys()) {
            const [readAccount, readTargets] = JSON.parse(readKey) as [string, string];
            if (readAccount === accountKey && (JSON.parse(readTargets) as DeviceScope[]).some(item => deviceScopeKey(item) === target)) {
              sharedReads.delete(readKey);
            }
          }
        }
        // Share the acknowledged choice with mounted menus without a stale read.
        window.dispatchEvent(
          new CustomEvent(STARS_CHANGED, { detail: { accountKey, choice: response } })
        );
        return true;
      } catch {
        if (accountRef.current === accountKey) setError('Could not save your star. Try again.');
        return false;
      } finally {
        setPendingStar(accountKey, key);
      }
    },
    [ready, accountKey, localDeviceId]
  );
  const setStarred = useCallback(
    async (ref: Ref, starred: boolean) => {
      const saved = await saveStar(ref, starred);
      if (!saved || starred) return;
      // Unstarring also clears copies an older client saved under another device,
      // so the chat cannot linger in Starred after every surface shows it off.
      const identity = chatStarIdentity(ref);
      const chatKey = chatStarChatKey(ref);
      const stale = choicesRef.current.filter(
        choice => choice.starred && chatStarChatKey(choice) === chatKey && chatStarIdentity(choice) !== identity
      );
      for (const { deviceId, employeeId, sessionId } of stale) {
        await saveStar({ deviceId, employeeId, sessionId }, false);
      }
    },
    [saveStar]
  );
  const loading = enabled && Boolean(accountKey) && loadingAccountKey === accountKey;
  const currentHydration = hydration?.accountKey === accountKey ? hydration : null;
  const loadingSummaries = ready && hydrateMissing && missingKey !== '[]' && currentHydration?.key !== missingKey;
  return { choices, hydrated: ready ? currentHydration?.summaries ?? [] : [], ready, loading, loadingSummaries, pending, error, refresh, setStarred };
}
