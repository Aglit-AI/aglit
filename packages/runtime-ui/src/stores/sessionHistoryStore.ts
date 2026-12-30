import { isCustomerHostGuestView } from '../api/customer-host-transport';
import {
  P1ChatConversation,
  P1ChatConversationSummary,
  RuntimeApiEndpoint,
  buildRuntimeApiPath,
} from '@aglit-ai/types';
import { create } from 'zustand';
import { loadRemoteDeviceInventory, peekRemoteDeviceInventory } from './remoteDeviceInventory';

import {
  getNativeRemoteDeviceId,
  isNativeRemoteSessionContext,
  requestNativeDeviceRecentChats,
} from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { requestScopedRemoteJson } from '../api/scoped-remote-request';
import { RemoteRequestGate } from '../utils/remoteRequestGate';

import { getRuntimeAPI } from '../api/runtime-api';
import {
  getRemoteDeviceId,
  getRemotePublicApiAuthHeaders,
  isRemoteAccessAuthReady,
  setPublicChatSessionOwnerToken,
} from '../config/api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { getPublicChatAuthGeneration, getRemoteUserEmail } from '../config/api-auth-storage';
import {
  INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
  INITIAL_SESSION_HISTORY_PAGE_SIZE,
  RECENT_CONVERSATIONS_PAGE_SIZE,
} from '../constants/sessionHistoryPagination';
import { resolveConversationDisplayTitle } from '../utils/conversationDisplayTitle';
import { useProviderSettingsStore } from './providerSettingsStore';
import { useRemoteScopeStore } from './remoteScopeStore';
import { useRemoteBootstrapStore } from './remoteBootstrapStore';

type LoadRecentConversationsResult = {
  success: boolean;
  skipped?: boolean;
  /** Set when the read failed only because the device was briefly unreachable. */
  retryAfterMs?: number;
};

// A device channel socket drop, a Staging release switch or a gateway 5xx is transient.
// Recent chats retry as soon as the device answers again instead of backing off.
const TRANSIENT_HISTORY_STATUSES = new Set([408, 502, 503, 504, 524, 530]);
const transientHistoryRetryMs = (error: unknown): number | undefined => {
  const failure = (error ?? {}) as { status?: number; retryAfterMs?: number; name?: string };
  const transient = failure.status === undefined
    ? error instanceof TypeError || failure.name === 'TimeoutError'
    : TRANSIENT_HISTORY_STATUSES.has(failure.status);
  if (!transient) return undefined;
  const hinted = Number(failure.retryAfterMs);
  return Math.min(Math.max(Number.isFinite(hinted) && hinted > 0 ? hinted : 2_000, 1_000), 15_000);
};

// Selected/local history retains its existing request coalescing. Global target
// reads use their independent verified channels and never retain denial errors.
const recentDeviceRequests = new RemoteRequestGate();

type RecentChatTarget = { deviceId: string };

// Publish each completed device while the remaining devices get their own
// timeout. Temporarily shorten reads for a computer that stopped responding.
const RECENT_TARGET_TIMEOUT_MS = 45_000;
const RECENT_TARGET_UNREACHABLE_TIMEOUT_MS = 3_000;
const RECENT_TARGET_UNREACHABLE_MS = 60_000;
const recentTargetUnreachableUntil = new Map<string, number>();
const RECENT_TARGET_ACCESS_RETRY_MS = 60_000;
type RecentAccessStatus = 401 | 403;
const deniedRecentTargets = new Map<string, { status: RecentAccessStatus; expiresAt: number }>();
const recentHistoryWarning = (page: { partialHistory?: boolean; accessStatus?: RecentAccessStatus }) => {
  if (page.accessStatus === 403) return "Access was denied for some employees' chats.";
  if (page.accessStatus === 401) return "Some employees' chats require authentication.";
  return page.partialHistory ? "Some employees' chats could not be loaded." : null;
};
function recentTargetTimeoutError(): Error {
  const error = new Error('Computer did not answer in time');
  error.name = 'TimeoutError';
  return error;
}
type RecentHistoryBoundary = { activity: string; id: string };
function isBeforeRecentBoundary(row: RemoteSummaryLike, boundary: RecentHistoryBoundary): boolean {
  const activity = row.lastActivity === undefined ? NaN : new Date(row.lastActivity).getTime();
  const time = Date.parse(boundary.activity);
  return activity < time || (activity === time && typeof row.id === 'string' && row.id < boundary.id);
}
const sortRecentSummaries = (summaries: P1ChatConversationSummary[]) =>
  summaries.sort(
    (a, b) =>
      new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime() ||
      (a.id === b.id ? 0 : a.id < b.id ? 1 : -1)
  );

let recentConversationsLoadPromise: Promise<LoadRecentConversationsResult> | null = null;
let recentConversationsLastRequestKey: string | null = null;
let recentConversationsLastRequestAt = 0;
let recentConversationsActiveScopeKey: string | null = null;
let recentConversationsActiveFilterKey: string | null = null;
let recentConversationsRequestGeneration = 0;
const RECENT_CONVERSATIONS_REQUEST_DEDUPE_MS = 750;
// One shared history cache, partitioned by the existing authorized query identity.
// The active UI snapshot remains summaries; these entries retain competing header/Tasks pages.
type RecentConversationPage = {
  summaries: P1ChatConversationSummary[];
  defaultSummaries?: P1ChatConversationSummary[];
  totalCount: number;
  lastScanTime: Date | null;
  hasMore: boolean;
  nextOffset: number;
  nextBoundary?: RecentHistoryBoundary;
  unavailableTargets?: RecentChatTarget[];
  partialHistory?: boolean;
  accessStatus?: RecentAccessStatus;
  targetKey?: string;
};
type RecentReadFailure = { status?: number; unavailableTargets?: RecentChatTarget[]; accessStatus?: RecentAccessStatus };
type RecentConversationCacheEntry = {
  scopeKey: string;
  requestedAt: number;
  invalidated?: boolean;
  page?: RecentConversationPage;
  promise?: Promise<LoadRecentConversationsResult>;
};
const recentConversationPages = new Map<string, RecentConversationCacheEntry>();
let recentConversationCacheContext: string | null = null;
let recentConversationCacheEpoch = 0;
const MAX_RECENT_CONVERSATION_QUERIES = 32;

const isInternalHiddenConversationId = (sessionId: string | null | undefined): boolean => {
  if (!sessionId) return false;
  return (
    sessionId.startsWith('proof-verifier-') ||
    sessionId.startsWith('deploy-mcp-canary-') ||
    sessionId === 'resume-helper'
  );
};

type LoadRecentConversationsOptions = {
  /** A display scope, intersected with the authenticated account inventory. */
  employeeScope?: { deviceId: string };
  /** Optional "chats only from this user" query; omitted by default. */
  remoteAuthUserEmail?: string;
  force?: boolean;
  retryDeniedTargets?: boolean;
};

// A refresh that arrives while a read is in flight runs once more after it: the in-flight read
// may have started before the change (e.g. a just-created chat) that asked for the refresh.
let recentConversationsTrailingRefresh: Promise<unknown> | null = null;

let recentConversationsActiveQuery: {
  limit: number;
  employeeId?: string;
  options?: LoadRecentConversationsOptions;
} | null = null;

interface SessionHistoryState {
  summaries: P1ChatConversationSummary[];
  defaultSummaries: P1ChatConversationSummary[];
  currentConversation: P1ChatConversation | null;
  loading: boolean;
  recentHistoryError: string | null;
  lastScanTime: Date | null;
  totalCount: number;
  hasMore: boolean;
  /** Backend rows consumed, before hidden-row filtering or deduplication. */
  nextOffset: number;
  loadRecentConversations: (
    limit?: number,
    employeeId?: string,
    offset?: number,
    options?: LoadRecentConversationsOptions
  ) => Promise<LoadRecentConversationsResult>;
  loadConversation: (sessionId: string, employeeId: string) => Promise<void>;
  refreshHistory: () => Promise<void>;
  clearCurrentConversation: () => void;
  loadPersistedRemoteRecents: (deviceId?: string | null) => boolean;
}

type RemoteSummaryLike = {
  id?: string;
  employeeId?: string;
  agentName?: string;
  title?: string;
  lastActivity?: string | number | Date;
  lastMessageActivity?: string | number | Date;
  startTime?: string | number | Date;
  messageCount?: number;
  toolExecutionCount?: number;
  hasErrors?: boolean;
  hasPendingApproval?: boolean;
  preview?: string;
  status?: 'active' | 'paused' | 'completed' | string;
  executionStatus?:
    | 'running'
    | 'queued'
    | 'resuming'
    | 'interrupted'
    | 'unfinished'
    | 'blocked'
    | 'completed'
    | string;
  sessionOwnerToken?: string;
  sessionContext?: P1ChatConversationSummary['sessionContext'] | Record<string, unknown>;
  recentPreviewFramePath?: string | null;
  recentPreviewFramePaths?: string[] | null;
  previewFramePath?: string | null;
  previewFramePaths?: string[] | null;
  latestPreviewFramePath?: string | null;
  latestFramePath?: string | null;
  recentPreviewFirstMessage?: string | null;
  recentPreviewLatestMessage?: string | null;
  recentPreviewLatestKind?: string | null;
  recentPreviewLatestIsReasoning?: boolean | null;
};

const isRemoteChatMode = (): boolean => {
  return typeof window !== 'undefined' && getRemoteRuntime().enabled && !isCustomerHostGuestView();
};

const normalizeRemoteAuthUserEmailFilter = (value?: string | null): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return trimmed.length > 0 ? trimmed : undefined;
};

const hasUsableRemoteWorkspaceAuth = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  if (!isRemoteChatMode()) {
    return true;
  }
  const remoteScopeAuthReady = useRemoteScopeStore.getState().authReady;
  return isGlobalRecentChats() || remoteScopeAuthReady || isRemoteAccessAuthReady();
};

const isUnsupportedRemotePublicHistoryError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const normalized = message.toLowerCase();
  return (
    normalized.includes('authentication required') ||
    normalized.includes('api key is required') ||
    normalized.includes('remote public chat access is not enabled for this agent') ||
    normalized.includes('remote public chat access is not enabled')
  );
};

const shouldSuppressRemoteHistory = (): boolean => {
  // Device-only desktop/terminal pages still share the same recent-chat sidebar.
  // Suppressing here leaves stale or empty recents when users switch surfaces.
  return false;
};

const REMOTE_RECENTS_STORAGE_KEY_PREFIX = 'aglit-remote-recents-v2-';

function getRemoteRecentsStorageKey(deviceId: string | null): string {
  const d = deviceId ? deviceId.trim() : '';
  const account =
    useRemoteScopeStore.getState().activeContext?.authenticatedEmail || getRemoteUserEmail();
  return `${REMOTE_RECENTS_STORAGE_KEY_PREFIX}${JSON.stringify([account?.toLowerCase(), d])}`;
}

function persistRemoteRecents(
  deviceId: string | null,
  data: {
    summaries: P1ChatConversationSummary[];
    totalCount: number;
    hasMore: boolean;
    nextOffset: number;
    lastScanTime: Date | null;
  }
) {
  if (!deviceId || !getRemoteRuntime().authReady || !getRemoteUserEmail()) return;
  const key = getRemoteRecentsStorageKey(deviceId);
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        summaries: data.summaries,
        totalCount: data.totalCount,
        hasMore: data.hasMore,
        nextOffset: data.nextOffset,
        lastScanTime: data.lastScanTime ? data.lastScanTime.toISOString() : null,
        savedAt: Date.now(),
      })
    );
  } catch {
    // ignore quota or other storage errors
  }
}

function loadPersistedRemoteRecents(deviceId: string | null): {
  summaries: P1ChatConversationSummary[];
  totalCount: number;
  hasMore: boolean;
  nextOffset: number;
  lastScanTime: Date | null;
} | null {
  if (!deviceId || !getRemoteRuntime().authReady || !getRemoteUserEmail()) return null;
  const key = getRemoteRecentsStorageKey(deviceId);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.summaries) || parsed.summaries.length === 0) return null;
    if (parsed.savedAt && Date.now() - parsed.savedAt > 24 * 60 * 60 * 1000) return null; // 1 day expiry
    const summaries = parsed.summaries
      .map((s: any) => normalizeSummary(s))
      .filter((s: any): s is P1ChatConversationSummary => !!s)
      .filter((summary: P1ChatConversationSummary) => !isInternalHiddenConversationId(summary.id));
    return {
      summaries,
      totalCount: typeof parsed.totalCount === 'number' ? parsed.totalCount : summaries.length,
      nextOffset:
        typeof parsed.nextOffset === 'number' && Number.isFinite(parsed.nextOffset)
          ? Math.max(0, parsed.nextOffset)
          : summaries.length,
      hasMore: !!parsed.hasMore,
      lastScanTime: parsed.lastScanTime ? new Date(parsed.lastScanTime) : null,
    };
  } catch {
    return null;
  }
}

const normalizeSummary = (summary: RemoteSummaryLike): P1ChatConversationSummary | null => {
  const id = typeof summary.id === 'string' ? summary.id.trim() : '';
  if (!id) {
    return null;
  }

  const lastActivitySource = summary.lastActivity ?? summary.startTime ?? new Date().toISOString();
  const lastActivityDate = new Date(lastActivitySource);
  const lastActivity = Number.isNaN(lastActivityDate.getTime())
    ? new Date().toISOString()
    : lastActivityDate.toISOString();
  const lastMessageActivity =
    summary.lastMessageActivity != null
      ? (() => {
          const value = new Date(summary.lastMessageActivity);
          return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
        })()
      : undefined;
  const normalizedSessionContext: Record<string, unknown> =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? { ...(summary.sessionContext as Record<string, unknown>) }
      : {};
  const previewFramePathCandidates = [
    ...(Array.isArray(normalizedSessionContext.recentPreviewFramePaths)
      ? normalizedSessionContext.recentPreviewFramePaths
      : []),
    ...(Array.isArray(normalizedSessionContext.previewFramePaths)
      ? normalizedSessionContext.previewFramePaths
      : []),
    typeof normalizedSessionContext.recentPreviewFramePath === 'string'
      ? normalizedSessionContext.recentPreviewFramePath
      : null,
    ...(Array.isArray(summary.recentPreviewFramePaths) ? summary.recentPreviewFramePaths : []),
    ...(Array.isArray(summary.previewFramePaths) ? summary.previewFramePaths : []),
    summary.recentPreviewFramePath,
    summary.previewFramePath,
    summary.latestPreviewFramePath,
    summary.latestFramePath,
    normalizedSessionContext.terminalFramePath,
    normalizedSessionContext.latestTerminalFramePath,
  ];
  const recentPreviewFramePath =
    previewFramePathCandidates.find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0
    ) ?? null;

  if (recentPreviewFramePath) {
    normalizedSessionContext.recentPreviewFramePath = recentPreviewFramePath;
  }
  if (
    typeof normalizedSessionContext.recentPreviewFirstMessage !== 'string' &&
    typeof summary.recentPreviewFirstMessage === 'string' &&
    summary.recentPreviewFirstMessage.trim().length > 0
  ) {
    normalizedSessionContext.recentPreviewFirstMessage = summary.recentPreviewFirstMessage.trim();
  }
  if (
    typeof normalizedSessionContext.recentPreviewLatestMessage !== 'string' &&
    typeof summary.recentPreviewLatestMessage === 'string' &&
    summary.recentPreviewLatestMessage.trim().length > 0
  ) {
    normalizedSessionContext.recentPreviewLatestMessage = summary.recentPreviewLatestMessage.trim();
  }
  if (
    typeof normalizedSessionContext.recentPreviewLatestKind !== 'string' &&
    typeof summary.recentPreviewLatestKind === 'string' &&
    summary.recentPreviewLatestKind.trim().length > 0
  ) {
    normalizedSessionContext.recentPreviewLatestKind = summary.recentPreviewLatestKind.trim();
  }
  if (
    typeof normalizedSessionContext.recentPreviewLatestIsReasoning !== 'boolean' &&
    typeof summary.recentPreviewLatestIsReasoning === 'boolean'
  ) {
    normalizedSessionContext.recentPreviewLatestIsReasoning =
      summary.recentPreviewLatestIsReasoning;
  }
  if (
    typeof normalizedSessionContext.executionStatus !== 'string' &&
    typeof summary.executionStatus === 'string'
  ) {
    normalizedSessionContext.executionStatus = summary.executionStatus;
  }

  return {
    id,
    employeeId: typeof summary.employeeId === 'string' ? summary.employeeId : 'root-agent',
    agentName: typeof summary.agentName === 'string' ? summary.agentName : 'Assistant',
    title: resolveConversationDisplayTitle({
      title: typeof summary.title === 'string' ? summary.title : '',
      sessionContext: normalizedSessionContext,
      taskId:
        typeof normalizedSessionContext.taskId === 'string'
          ? normalizedSessionContext.taskId
          : null,
    }).title,
    lastActivity,
    messageCount: typeof summary.messageCount === 'number' ? summary.messageCount : 0,
    toolExecutionCount:
      typeof summary.toolExecutionCount === 'number' ? summary.toolExecutionCount : 0,
    hasErrors: typeof summary.hasErrors === 'boolean' ? summary.hasErrors : false,
    ...(lastMessageActivity ? { lastMessageActivity } : {}),
    ...(typeof summary.hasPendingApproval === 'boolean'
      ? { hasPendingApproval: summary.hasPendingApproval }
      : {}),
    ...(typeof summary.preview === 'string' ? { preview: summary.preview } : {}),
    status:
      summary.status === 'active' || summary.status === 'paused' || summary.status === 'completed'
        ? summary.status
        : 'completed',
    ...(typeof summary.executionStatus === 'string'
      ? { executionStatus: summary.executionStatus }
      : {}),
    ...(Object.keys(normalizedSessionContext).length > 0
      ? { sessionContext: normalizedSessionContext }
      : {}),
  } as unknown as P1ChatConversationSummary;
};

const isGlobalRecentChats = () => {
  const bootstrap = useRemoteBootstrapStore.getState();
  return isRemoteChatMode() && Boolean(bootstrap.remoteAccountLabel);
};

const eligibleRecentChatTargets = (
  inventory: NonNullable<ReturnType<typeof peekRemoteDeviceInventory>>,
  deviceId?: string
) => inventory.devices.flatMap<RecentChatTarget>(device =>
  device.enabled !== false && device.deviceId && (!deviceId || device.deviceId === deviceId)
    ? [{ deviceId: device.deviceId }]
    : []
);

const recentTargetKey = (targets: RecentChatTarget[]) => JSON.stringify(targets.map(target => target.deviceId).sort());

const peekRecentTargetKey = (deviceId?: string) => {
  const inventory = peekRemoteDeviceInventory();
  return inventory ? recentTargetKey(eligibleRecentChatTargets(inventory, deviceId)) : undefined;
};

// Query the full account inventory; the header intentionally narrows its selector to the
// current employee. Every history request still crosses scoped authorization independently.
const recentChatTargets = async (deviceId?: string) => {
  const inventory = await loadRemoteDeviceInventory();
  if (!inventory?.success || !Array.isArray(inventory.devices)) {
    throw new Error('Accessible devices could not be loaded');
  }
  return eligibleRecentChatTargets(inventory, deviceId);
};

export const loadRecentConversationSummaries = async (
  limit: number,
  employeeId?: string,
  offset?: number,
  options?: LoadRecentConversationsOptions,
  before?: RecentHistoryBoundary,
  onProgress?: (page: RecentConversationPage) => void
): Promise<RecentConversationPage> => {
  if (shouldSuppressRemoteHistory()) {
    return {
      summaries: [],
      totalCount: 0,
      lastScanTime: null,
      hasMore: false,
      nextOffset: 0,
    };
  }
  const isRemote = isRemoteChatMode();
  if (isRemote && !hasUsableRemoteWorkspaceAuth()) {
    return {
      summaries: [],
      totalCount: 0,
      lastScanTime: null,
      hasMore: false,
      nextOffset: 0,
    };
  }
  const showHiddenChats = useProviderSettingsStore.getState().showHiddenChats;
  const normalizedOffset = Math.max(0, offset ?? 0);
  const normalizedEmployeeId =
    typeof employeeId === 'string' && employeeId.trim().length > 0 ? employeeId.trim() : null;
  const remoteAuthUserEmail = normalizeRemoteAuthUserEmailFilter(options?.remoteAuthUserEmail);
  if (isGlobalRecentChats()) {
    const targets = await recentChatTargets(options?.employeeScope?.deviceId);
    const targetKey = recentTargetKey(targets);
    if (!targets.length)
      return {
        summaries: [],
        totalCount: 0,
        hasMore: false,
        nextOffset: 0,
        lastScanTime: new Date(),
        targetKey,
      };
    const nativeContext = isNativeRemoteSessionContext();
    const nativeDeviceId = getNativeRemoteDeviceId();
    const selectedDeviceId = getRemoteDeviceId();
    // Start the open device on the first pass. Inventory order can otherwise put
    // its verified channel behind four separate remote handshakes. This array
    // belongs to this read only. The merged page is still ordered by activity.
    const now = Date.now();
    const priority = ({ deviceId }: RecentChatTarget) => {
      if (deviceId === selectedDeviceId) return 0;
      if (nativeContext && deviceId === nativeDeviceId) return 1;
      return (recentTargetUnreachableUntil.get(deviceId) ?? 0) > now ? 3 : 2;
    };
    targets.sort((left, right) => priority(left) - priority(right));
    const account = getRemoteUserEmail()?.trim().toLowerCase();
    const authGeneration = getPublicChatAuthGeneration();
    const readTarget = async (target: RecentChatTarget) => {
      const request = {
        deviceId: target.deviceId,
        limit: Math.min(RECENT_CONVERSATIONS_PAGE_SIZE, limit),
        offset: 0,
        ...(normalizedEmployeeId ? { employeeId: normalizedEmployeeId } : {}),
        ...(remoteAuthUserEmail ? { remoteAuthUserEmail } : {}),
        ...(showHiddenChats ? { includeHidden: true } : {}),
      };
      // Native history may open several original homes; bound the whole employee read.
      const knownUnreachable = (recentTargetUnreachableUntil.get(target.deviceId) ?? 0) > Date.now();
      const signal = AbortSignal.timeout(knownUnreachable
        ? RECENT_TARGET_UNREACHABLE_TIMEOUT_MS : RECENT_TARGET_TIMEOUT_MS);
      // The inventory only selects a target. Each read still proves possession of
      // that device's verified channel and decodes its authenticated response.
      const path = new URL(
        buildRuntimeApiPath(RuntimeApiEndpoint.LIST_CHATS, {}, 'remote'),
        window.location.origin
      );
      for (const [key, value] of Object.entries(request)) {
        path.searchParams.set(key, String(value));
      }
      const selectedNativeTarget = nativeContext &&
        target.deviceId === getNativeRemoteDeviceId() && target.deviceId === getRemoteDeviceId();
      type NativeRecentPage = {
        historySource?: string;
        historyPagination?: string;
        summaries?: RemoteSummaryLike[];
        defaultSummaries?: RemoteSummaryLike[];
        totalCount?: number;
        hasMore?: boolean;
        partial?: boolean;
      };
      const desired = limit + normalizedOffset;
      const data = { historySource: 'codex', summaries: [] as RemoteSummaryLike[],
        defaultSummaries: [] as RemoteSummaryLike[], totalCount: 0, hasMore: true, partial: false };
      const readPage = async () => {
        path.searchParams.set('offset', String(request.offset));
        path.searchParams.set('limit', String(request.limit));
        return (selectedNativeTarget
          ? await getRuntimeAPI().fetchJson('GET', `/chats${path.search}`, undefined, { signal })
          : nativeContext
            ? await requestNativeDeviceRecentChats({ ...request, signal })
            : await requestScopedRemoteJson(target, `${path.pathname}${path.search}`, 'GET', undefined, { signal })) as NativeRecentPage;
      };
      const validatePage = (page: NativeRecentPage) => {
        if (!page || !Array.isArray(page.summaries) || page.historySource !== 'codex' ||
            typeof page.hasMore !== 'boolean') throw new Error('Native Codex recent chat summaries unavailable');
        if (!page.summaries.length && page.hasMore) throw new Error('Native recent chat page did not advance');
        return page.summaries;
      };
      let firstLegacyPage: NativeRecentPage | undefined;
      if (before && (!nativeContext || selectedNativeTarget)) {
        path.searchParams.set('beforeActivity', before.activity);
        path.searchParams.set('beforeId', before.id);
        const page = await readPage();
        if (page?.historyPagination === 'keyset-v1') {
          const summaries = validatePage(page);
          return normalizeTargetPage({ summaries, defaultSummaries: page.defaultSummaries ?? [],
            totalCount: page.totalCount ?? summaries.length, hasMore: page.hasMore === true,
            partial: page.partial === true }, target.deviceId);
        }
        firstLegacyPage = page;
        path.searchParams.delete('beforeActivity');
        path.searchParams.delete('beforeId');
      }
      let targetOffset = 0;
      while (data.summaries.length < (before ? limit : desired) && data.hasMore) {
        signal.throwIfAborted();
        request.offset = targetOffset;
        const page = firstLegacyPage ?? await readPage();
        firstLegacyPage = undefined;
        const rows = validatePage(page);
        if (!targetOffset) data.defaultSummaries = page.defaultSummaries ?? [];
        targetOffset += rows.length;
        const remaining = before ? rows.filter(row => isBeforeRecentBoundary(row, before)) : rows;
        data.summaries.push(...remaining);
        data.totalCount = Math.max(data.totalCount, page.totalCount ?? targetOffset);
        data.hasMore = page.hasMore === true;
        data.partial ||= page.partial === true;
      }
      return normalizeTargetPage(data, target.deviceId);
    };
    function normalizeTargetPage(data: {
      summaries: RemoteSummaryLike[];
      defaultSummaries: RemoteSummaryLike[];
      totalCount: number;
      hasMore: boolean;
      partial: boolean;
    }, deviceId: string) {
      return {
        ...data,
        defaultSummaries: (data.defaultSummaries ?? [])
          .map(item =>
            normalizeSummary({
              ...item,
              sessionContext: {
                ...item.sessionContext,
                deviceId,
              },
            })
          )
          .filter(
            (item): item is P1ChatConversationSummary =>
              Boolean(item) && !isInternalHiddenConversationId(item?.id)
          ),
        summaries: data.summaries
          .map(item =>
            normalizeSummary({
              ...item,
              sessionContext: {
                ...item.sessionContext,
                deviceId,
              },
            })
          )
          .filter((item): item is P1ChatConversationSummary => Boolean(item)),
      };
    }
    // Bound cross-device handshakes without retaining failed authorization results.
    const results: PromiseSettledResult<Awaited<ReturnType<typeof readTarget>>>[] = [];
    const retainTarget = (_target: RecentChatTarget, index: number) => {
      const result = results[index];
      if (!result) return true;
      if (result.status === 'fulfilled') return result.value.partial;
      const status = result.reason?.status;
      return !status || status >= 500 || status === 408 || status === 429;
    };
    const recentAccessStatus = (): RecentAccessStatus | undefined => {
      let status: RecentAccessStatus | undefined;
      for (const result of results) {
        if (result?.status !== 'rejected') continue;
        if (result.reason?.status === 403) return 403;
        if (result.reason?.status === 401) status = 401;
      }
      return status;
    };
    const publishProgress = () => {
      if (!onProgress) return;
      const pages = results.flatMap(result => result?.status === 'fulfilled' ? [result.value] : []);
      if (!pages.length) return;
      const summaries = sortRecentSummaries(pages.flatMap(page => page.summaries));
      const pageOffset = before ? 0 : normalizedOffset;
      const consumed = summaries.slice(pageOffset, pageOffset + limit);
      const last = consumed.at(-1);
      onProgress({
        summaries: consumed.filter(summary => !isInternalHiddenConversationId(summary.id)),
        defaultSummaries: pages.flatMap(page => page.defaultSummaries),
        totalCount: pages.reduce((count, page) => count + page.totalCount, 0),
        hasMore: summaries.length > pageOffset + limit || pages.some(page => page.hasMore),
        nextOffset: normalizedOffset + consumed.length,
        nextBoundary: last && typeof last.lastActivity === 'string'
          ? { activity: last.lastActivity, id: last.id } : undefined,
        lastScanTime: new Date(),
        targetKey,
        // Keep cached rows from devices still pending or transiently unavailable.
        unavailableTargets: targets.filter(retainTarget),
        partialHistory: results.some(result => result?.status === 'rejected') || pages.some(page => page.partial),
        accessStatus: recentAccessStatus(),
      });
    };
    let nextTarget = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, targets.length) }, async () => {
        while (nextTarget < targets.length) {
          const index = nextTarget++;
          const target = targets[index];
          const startedAt = Date.now();
          // An off-device native denial repeats on every background poll until
          // pairing or access changes. The explicit Retry button checks immediately.
          const denialKey = nativeContext && account && target.deviceId !== nativeDeviceId &&
            target.deviceId !== selectedDeviceId
            ? JSON.stringify([account, authGeneration, target.deviceId]) : null;
          const cached = denialKey ? deniedRecentTargets.get(denialKey) : undefined;
          if (cached && !options?.retryDeniedTargets && cached.expiresAt > startedAt) {
            results[index] = { status: 'rejected', reason: { status: cached.status } };
            publishProgress();
            continue;
          }
          try {
            const page = await readTarget(target);
            results[index] = { status: 'fulfilled', value: page };
            console.debug('[Recent Chats] device responded', { deviceId: target.deviceId, elapsedMs: Date.now() - startedAt });
            recentTargetUnreachableUntil.delete(target.deviceId);
            if (denialKey) deniedRecentTargets.delete(denialKey);
          } catch (reason) {
            const status = (reason as { status?: number } | undefined)?.status;
            const name = (reason as { name?: string } | undefined)?.name;
            const timedOut = name === 'TimeoutError' || name === 'AbortError';
            const nativeBridge = nativeContext &&
              (target.deviceId !== getNativeRemoteDeviceId() || target.deviceId !== getRemoteDeviceId());
            console.warn('[Recent Chats] device read failed', {
              deviceId: target.deviceId, elapsedMs: Date.now() - startedAt, nativeBridge, status, reason,
            });
            results[index] = {
              status: 'rejected',
              reason: timedOut && name !== 'TimeoutError' ? recentTargetTimeoutError() : reason,
            };
            if (timedOut || (status !== undefined && (status >= 500 || status === 408))) {
              recentTargetUnreachableUntil.set(target.deviceId, Date.now() + RECENT_TARGET_UNREACHABLE_MS);
            }
            if (denialKey && (status === 401 || status === 403)) {
              deniedRecentTargets.delete(denialKey);
              deniedRecentTargets.set(denialKey, { status, expiresAt: Date.now() + RECENT_TARGET_ACCESS_RETRY_MS });
              if (deniedRecentTargets.size > 128) deniedRecentTargets.delete(deniedRecentTargets.keys().next().value!);
            }
          }
          publishProgress();
        }
      })
    );
    const pages = results.flatMap(result => (result.status === 'fulfilled' ? [result.value] : []));
    // Only retain display rows for transient failures from targets still in the
    // authorized inventory. A denied/removed target must disappear immediately.
    const unavailableTargets = targets.filter(retainTarget);
    if (results.length && (!pages.length ||
        !pages.some(page => page.summaries.length > 0) && results.some(result => result.status === 'rejected'))) {
      // Preserve display rows only for still-admitted transient failures. A denied
      // target must not survive in the cache just because another read failed.
      throw Object.assign(new Error('Recent chats could not be loaded'), {
        unavailableTargets, accessStatus: recentAccessStatus(),
      });
    }
    const summaries = sortRecentSummaries(pages.flatMap(page => page.summaries));
    const pageOffset = before ? 0 : normalizedOffset;
    const consumedPage = summaries.slice(pageOffset, pageOffset + limit);
    const last = consumedPage.at(-1);
    return {
      summaries: consumedPage.filter(summary => !isInternalHiddenConversationId(summary.id)),
      targetKey,
      unavailableTargets,
      partialHistory: results.some(result => result.status === 'rejected') || pages.some(page => page.partial),
      accessStatus: recentAccessStatus(),
      nextOffset: normalizedOffset + consumedPage.length,
      nextBoundary: last && typeof last.lastActivity === 'string' ? { activity: last.lastActivity, id: last.id } : undefined,
      defaultSummaries: pages.flatMap(page => page.defaultSummaries),
      totalCount: Math.max(normalizedOffset + consumedPage.length, pages.reduce(
        (count, page) => count + (page.totalCount ?? page.summaries.length),
        0
      )),
      hasMore:
        consumedPage.length > 0 &&
        (summaries.length > pageOffset + limit || pages.some(page => page.hasMore)),
      lastScanTime: new Date(),
    };
  }
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(normalizedOffset),
    ...(normalizedEmployeeId ? { employeeId: normalizedEmployeeId } : {}),
    ...(showHiddenChats ? { includeHidden: 'true' } : {}),
    ...(remoteAuthUserEmail ? { remoteAuthUserEmail } : {}),
  });
  const readSelectedDevice = async () => (await recentDeviceRequests.run(
    JSON.stringify([
      buildRecentConversationScopeKey(),
      query.toString(),
      getRemotePublicApiAuthHeaders(),
    ]),
    () =>
      getRuntimeAPI().fetchJson<{
        success?: boolean;
        historyPagination?: string;
        summaries?: RemoteSummaryLike[];
        defaultSummaries?: RemoteSummaryLike[];
        conversations?: RemoteSummaryLike[];
        chats?: RemoteSummaryLike[];
        totalCount?: number;
        lastScanTime?: string;
        hasMore?: boolean;
      }>('GET', `/chats?${query.toString()}`)
  )) ?? {
    summaries: [],
  };

  if (before) {
    query.set('offset', '0');
    query.set('beforeActivity', before.activity);
    query.set('beforeId', before.id);
  }
  let data = await readSelectedDevice();
  const keyset = before !== undefined && data.historyPagination === 'keyset-v1';
  if (before && !keyset) {
    query.set('offset', String(normalizedOffset));
    query.delete('beforeActivity');
    query.delete('beforeId');
    data = await readSelectedDevice();
  }
  const sourceItems = Array.isArray(data.summaries)
    ? data.summaries
    : Array.isArray(data.conversations)
      ? data.conversations
      : Array.isArray(data.chats)
        ? data.chats
        : [];
  if (isRemoteChatMode()) {
    for (const item of sourceItems) {
      const sessionId = typeof item?.id === 'string' ? item.id.trim() : '';
      const ownerToken =
        typeof item?.sessionOwnerToken === 'string' ? item.sessionOwnerToken.trim() : '';
      if (sessionId && ownerToken) {
        setPublicChatSessionOwnerToken(sessionId, ownerToken);
      }
    }
  }
  const summaries = sourceItems
    .map(item => normalizeSummary(item))
    .filter((item): item is P1ChatConversationSummary => Boolean(item))
    .filter(summary => !isInternalHiddenConversationId(summary.id));

  const lastItem = sourceItems.at(-1);
  const last = lastItem ? normalizeSummary(lastItem) : null;
  return {
    summaries,
    nextOffset: normalizedOffset + sourceItems.length,
    nextBoundary: data.historyPagination === 'keyset-v1' && last && typeof last.lastActivity === 'string'
      ? { activity: last.lastActivity, id: last.id } : undefined,
    defaultSummaries: (data.defaultSummaries ?? [])
      .map(item => normalizeSummary(item))
      .filter(
        (item): item is P1ChatConversationSummary =>
          Boolean(item) && !isInternalHiddenConversationId(item?.id)
      ),
    totalCount: typeof data.totalCount === 'number'
      ? data.totalCount + (keyset ? normalizedOffset : 0) : normalizedOffset + summaries.length,
    lastScanTime: data.lastScanTime ? new Date(data.lastScanTime) : null,
    hasMore:
      sourceItems.length > 0 &&
      (typeof data.hasMore === 'boolean'
        ? data.hasMore
        : typeof data.totalCount === 'number'
          ? normalizedOffset + sourceItems.length < data.totalCount
          : false),
  };
};

const buildRecentConversationRequestKey = (
  limit: number,
  employeeId?: string,
  offset?: number,
  options?: LoadRecentConversationsOptions
): string => {
  const isRemote = isRemoteChatMode();
  const deviceId = isRemote ? getRemoteDeviceId() : null;
  const showHiddenChats = useProviderSettingsStore.getState().showHiddenChats;
  return JSON.stringify({
    account: useRemoteBootstrapStore.getState().remoteAccountLabel,
    global: isGlobalRecentChats(),
    limit,
    employeeScope: options?.employeeScope ?? null,
    offset: offset ?? 0,
    employeeId: employeeId ?? null,
    showHiddenChats,
    deviceId: isGlobalRecentChats() ? null : (deviceId ?? null),
    remoteAuthUserEmail: normalizeRemoteAuthUserEmailFilter(options?.remoteAuthUserEmail) ?? null,
  });
};

const buildRecentConversationScopeKey = (
  employeeId?: string,
  options?: LoadRecentConversationsOptions
): string => {
  const isRemote = isRemoteChatMode();
  return JSON.stringify({
    remote: isRemote,
    employeeId: employeeId ?? null,
    employeeScope: options?.employeeScope ?? null,
    account: useRemoteBootstrapStore.getState().remoteAccountLabel,
    global: isGlobalRecentChats(),
    deviceId: isRemote && !isGlobalRecentChats() ? (getRemoteDeviceId() ?? null) : null,
  });
};

const buildRecentConversationCacheContext = () => JSON.stringify([
  useRemoteBootstrapStore.getState().remoteAccountLabel,
  useRemoteScopeStore.getState().cacheEpoch,
  getPublicChatAuthGeneration(),
  isGlobalRecentChats() ? null : useRemoteBootstrapStore.getState().remoteHeaderDevices.map(device => device.deviceId).sort(),
]);

export const useSessionHistoryStore = create<SessionHistoryState>((set, get) => ({
  summaries: [],
  defaultSummaries: [],
  currentConversation: null,
  loading: false,
  recentHistoryError: null,
  lastScanTime: null,
  totalCount: 0,
  hasMore: true,
  nextOffset: 0,

  loadRecentConversations: async (
    limit?: number,
    employeeId?: string,
    offset?: number,
    options?: LoadRecentConversationsOptions
  ) => {
    const isWorkspaceRemote = isRemoteChatMode();
    if (isWorkspaceRemote && !hasUsableRemoteWorkspaceAuth()) {
      recentConversationPages.clear();
      recentConversationCacheEpoch++;
      recentConversationsLastRequestKey = null;
      return { success: false, skipped: true };
    }

    // Lifecycle refreshes omit query arguments. Refresh the displayed range and
    // scope rather than replacing a paginated/selected list with ten global rows.
    const refreshActiveQuery = limit === undefined && employeeId === undefined &&
      offset === undefined && !options?.employeeScope && !options?.remoteAuthUserEmail;
    if (refreshActiveQuery) {
      for (const entry of recentConversationPages.values()) entry.invalidated = true;
    }
    // Do not let a live refresh supersede a page that is already being appended.
    if (refreshActiveQuery && recentConversationsLoadPromise) {
      if (!recentConversationsTrailingRefresh) {
        const trailing = recentConversationsLoadPromise
          .catch(() => undefined)
          .then(() => {
            if (recentConversationsTrailingRefresh === trailing) recentConversationsTrailingRefresh = null;
            return get().loadRecentConversations(undefined, undefined, undefined, options);
          });
        recentConversationsTrailingRefresh = trailing;
      }
      return recentConversationsTrailingRefresh as ReturnType<SessionHistoryState['loadRecentConversations']>;
    }
    const activeQuery = recentConversationsActiveQuery;
    if (refreshActiveQuery && activeQuery && buildRecentConversationScopeKey(activeQuery.employeeId, activeQuery.options) ===
          recentConversationsActiveScopeKey) {
      limit = Math.max(activeQuery.limit, get().nextOffset);
      employeeId = activeQuery.employeeId;
      options = { ...activeQuery.options, ...options, force: true };
    }
    limit ??= 10;

    const normalizedOffset = Math.max(0, Math.trunc(offset ?? 0));

    // Auto-seed persisted remote recents (device+ws keyed localStorage) into the store
    // the first time a load is requested for a remote workspace and we have no data yet.
    // This ensures *any* remote UI that calls loadRecentConversations (panel, Dashboard home,
    // etc.) immediately shows the last known chats on refresh/reload, while we still fetch
    // fresh below. Previously the seed was only in the panel, so other remote surfaces
    // (workspace home, etc.) would always start from scratch.
    if (
      isWorkspaceRemote &&
      !isGlobalRecentChats() &&
      normalizedOffset === 0 &&
      get().summaries.length === 0
    ) {
      const devId = getRemoteDeviceId() || null;
      if (devId) {
        const seeded = loadPersistedRemoteRecents(devId); // the helper, not the action
        if (seeded && seeded.summaries.length > 0) {
          set({
            summaries: seeded.summaries,
            nextOffset: seeded.nextOffset,
            totalCount: seeded.totalCount,
            hasMore: seeded.hasMore,
            lastScanTime: seeded.lastScanTime,
          });
          recentConversationsActiveScopeKey = buildRecentConversationScopeKey();
          console.log(
            '[sessionHistoryStore] auto-seeded remote recents on loadRecent (before fetch)',
            {
              devId,
              count: seeded.summaries.length,
            }
          );
        }
      }
    }

    let requestKey = buildRecentConversationRequestKey(limit, employeeId, normalizedOffset, options);
    const scopeKey = buildRecentConversationScopeKey(employeeId, options);
    const filterKey = JSON.stringify([
      normalizeRemoteAuthUserEmailFilter(options?.remoteAuthUserEmail) ?? null,
      useProviderSettingsStore.getState().showHiddenChats,
    ]);
    // Navigation changes the query, not the authorization boundary. Retain each
    // scope until sign-out/account or authorized inventory changes, with bounded LRU storage.
    const cacheContext = buildRecentConversationCacheContext();
    const cacheKey = JSON.stringify([scopeKey, filterKey]);
    if (recentConversationCacheContext !== cacheContext) {
      recentConversationPages.clear();
      recentConversationCacheEpoch++;
      recentConversationCacheContext = cacheContext;
      recentConversationsLastRequestKey = null;
      recentConversationsLastRequestAt = 0;
      recentConversationsLoadPromise = null;
      if (isGlobalRecentChats()) {
        recentConversationsActiveScopeKey = null;
        recentConversationsActiveFilterKey = null;
      }
    }
    const now = Date.now();
    const cached = normalizedOffset === 0 ? recentConversationPages.get(cacheKey) : undefined;
    const isGlobal = isGlobalRecentChats();
    const scopedDeviceId = options?.employeeScope?.deviceId;
    const currentTargetKey = isGlobal ? peekRecentTargetKey(scopedDeviceId) : undefined;
    if (isGlobal && cached?.page && currentTargetKey !== undefined && cached.page.targetKey !== currentTargetKey) {
      if (recentConversationsActiveScopeKey === scopeKey) {
        recentConversationsActiveScopeKey = null;
        recentConversationsActiveFilterKey = null;
      }
      cached.page = undefined;
      cached.invalidated = true;
    }
    const displayPage = !isGlobal || currentTargetKey !== undefined ? cached?.page : undefined;
    if (isGlobal && cached && !displayPage) cached.invalidated = true;
    if (cached?.promise && options?.retryDeniedTargets) {
      // If an automatic refresh already used the denial cooldown, replay
      // this exact query once it settles so the Retry click checks the device.
      const previous = cached.promise;
      return previous.then(() => get().loadRecentConversations(limit, employeeId, offset, options));
    }
    if (cached) {
      recentConversationPages.delete(cacheKey);
      recentConversationPages.set(cacheKey, cached);
      recentConversationsLastRequestKey = requestKey;
      recentConversationsLastRequestAt = cached.requestedAt;
      recentConversationsLoadPromise = cached.promise ?? null;
      if (displayPage) {
        // Refresh the loaded range instead of truncating appended pages.
        limit = Math.max(limit, displayPage.nextOffset);
        requestKey = buildRecentConversationRequestKey(limit, employeeId, normalizedOffset, options);
        recentConversationsLastRequestKey = requestKey;
        set({
          ...displayPage,
          defaultSummaries: displayPage.defaultSummaries ?? [],
          loading: false,
          recentHistoryError: recentHistoryWarning(displayPage),
        });
        recentConversationsActiveScopeKey = scopeKey;
        recentConversationsActiveFilterKey = filterKey;
        recentConversationsActiveQuery = {
          limit,
          employeeId,
          options: {
            employeeScope: options?.employeeScope,
            remoteAuthUserEmail: options?.remoteAuthUserEmail,
          },
        };
        if (!options?.force && !refreshActiveQuery && !cached.invalidated) return { success: true, skipped: true };
      }
      if (cached.promise) {
        set({
          loading: !displayPage,
          recentHistoryError: null,
          ...(recentConversationsActiveScopeKey !== scopeKey
            ? { summaries: [], defaultSummaries: [], totalCount: 0, nextOffset: 0 }
            : {}),
        });
        return cached.promise;
      }
    }
    if (recentConversationsLoadPromise && normalizedOffset > 0) {
      // A page from another employee/query cannot satisfy this pagination request.
      return recentConversationsActiveScopeKey === scopeKey
        ? recentConversationsLoadPromise
        : { success: false, skipped: true };
    }
    if (recentConversationsLoadPromise && recentConversationsLastRequestKey === requestKey) {
      return recentConversationsLoadPromise;
    }
    if (
      !options?.force &&
      !cached?.invalidated &&
      recentConversationsLastRequestKey === requestKey &&
      now - recentConversationsLastRequestAt < RECENT_CONVERSATIONS_REQUEST_DEDUPE_MS
    ) {
      return { success: true, skipped: true };
    }
    recentConversationsLastRequestKey = requestKey;
    recentConversationsLastRequestAt = now;
    const cacheEpoch = recentConversationCacheEpoch;
    const cacheEntry: RecentConversationCacheEntry = { scopeKey, requestedAt: now, page: cached?.page };
    if (normalizedOffset === 0) {
      recentConversationPages.set(cacheKey, cacheEntry);
      while (recentConversationPages.size > MAX_RECENT_CONVERSATION_QUERIES) {
        recentConversationPages.delete(recentConversationPages.keys().next().value!);
      }
    }
    const requestGeneration = ++recentConversationsRequestGeneration;
    const isScopeCurrent = () =>
      cacheEpoch === recentConversationCacheEpoch &&
      (!isGlobal || buildRecentConversationCacheContext() === cacheContext) &&
      buildRecentConversationScopeKey(employeeId, options) === scopeKey &&
      (normalizedOffset > 0 || recentConversationPages.get(cacheKey) === cacheEntry);
    const isCurrentRequest = () =>
      recentConversationsLastRequestKey === requestKey &&
      (normalizedOffset === 0 || requestGeneration === recentConversationsRequestGeneration) &&
      isScopeCurrent();
    const acceptsPage = (page: RecentConversationPage) => {
      if (!isScopeCurrent()) return false;
      const latestTargetKey = isGlobal ? peekRecentTargetKey(scopedDeviceId) : undefined;
      if (latestTargetKey === undefined || latestTargetKey === page.targetKey) return true;
      cacheEntry.page = undefined;
      cacheEntry.invalidated = true;
      if (isCurrentRequest()) {
        recentConversationsActiveScopeKey = null;
        recentConversationsActiveFilterKey = null;
        set({ summaries: [], defaultSummaries: [], totalCount: 0, nextOffset: 0, hasMore: false, loading: false });
      }
      return false;
    };

    recentConversationsLoadPromise = (async () => {
      set({
        loading: recentConversationsActiveScopeKey !== scopeKey || get().summaries.length === 0,
        recentHistoryError:
          recentConversationsActiveScopeKey === scopeKey && !options?.retryDeniedTargets
            ? get().recentHistoryError : null,
        ...(recentConversationsActiveScopeKey !== scopeKey
          ? { summaries: [], defaultSummaries: [], totalCount: 0, nextOffset: 0 }
          : {}),
      });
      try {
        const previousPage = recentConversationPages.get(cacheKey)?.page;
        const retainUnavailablePageRows = (page: RecentConversationPage) => {
          const retain = (previous: P1ChatConversationSummary[], fresh: P1ChatConversationSummary[]) => {
            const unavailable = new Set(page.unavailableTargets?.map(target => target.deviceId));
            const freshIds = new Set(fresh.map(row => row.id));
            return previous.filter(row => {
              const deviceId = row.sessionContext?.deviceId;
              return typeof deviceId === 'string' && unavailable.has(deviceId) && !freshIds.has(row.id);
            });
          };
          const summaries = sortRecentSummaries([
            ...page.summaries,
            ...retain(previousPage?.summaries ?? [], page.summaries),
          ]);
          return {
            ...page,
            summaries,
            defaultSummaries: [...(page.defaultSummaries ?? []),
              ...retain(previousPage?.defaultSummaries ?? [], page.defaultSummaries ?? [])],
            totalCount: Math.max(page.totalCount, summaries.length),
          };
        };
        const before = normalizedOffset > 0 && previousPage?.nextOffset === normalizedOffset
          ? previousPage.nextBoundary : undefined;
        const data = await loadRecentConversationSummaries(
          limit,
          employeeId,
          normalizedOffset,
          options,
          before,
          normalizedOffset === 0 ? page => {
            if (!acceptsPage(page)) return;
            const previous = previousPage;
            const progress = retainUnavailablePageRows(page);
            const { summaries } = progress;
            cacheEntry.page = progress;
            if (!isCurrentRequest()) return;
            set(state => {
              const preserveOlderPages = previous && previous.nextOffset > limit &&
                recentConversationsActiveScopeKey === scopeKey &&
                recentConversationsActiveFilterKey === filterKey;
              const olderRows = preserveOlderPages && page.nextBoundary
                ? previous.summaries.filter(row => isBeforeRecentBoundary(row, page.nextBoundary!))
                : [];
              const rows = [...summaries, ...olderRows.filter(row =>
                !summaries.some(fresh => fresh.id === row.id))];
              return { ...progress, summaries: rows,
                totalCount: Math.max(progress.totalCount, rows.length),
                ...(preserveOlderPages ? { nextOffset: state.nextOffset, hasMore: state.hasMore } : {}),
                loading: false, recentHistoryError: recentHistoryWarning(progress) ?? state.recentHistoryError };
            });
            recentConversationsActiveScopeKey = scopeKey;
            recentConversationsActiveFilterKey = filterKey;
          } : undefined
        );
        // The same query can overlap across SSE refreshes. Query identity alone
        // cannot distinguish an older response from the latest request.
        if (!acceptsPage(data)) {
          return { success: false, skipped: true };
        }
        // Only an accepted network response can update lifecycle state. Persisted recents
        // remain a display cache; opening a dialog must not replay them as live status.
        const { useSessionStreamingStore } = await import('./sessionStreamingStore');
        if (!acceptsPage(data)) return { success: false, skipped: true };
        useSessionStreamingStore.getState().reconcileHistorySummaries(data.summaries);
        if (normalizedOffset === 0) {
          cacheEntry.page = data.unavailableTargets?.length ? retainUnavailablePageRows(data) : data;
          cacheEntry.requestedAt = Date.now();
        }
        // A different valid query may own the UI now. Retain this page for opening
        // its surface without replacing the other surface's current rows.
        if (!isCurrentRequest()) return { success: true };
        let continuation = data.nextBoundary;
        set(state => {
          const shouldPreserveRemoteRows =
            isWorkspaceRemote &&
            !isGlobalRecentChats() &&
            normalizedOffset === 0 &&
            data.summaries.length === 0 &&
            state.summaries.length > 0 &&
            recentConversationsActiveScopeKey === scopeKey;
          const canRetainUnavailableRows =
            recentConversationsActiveScopeKey === scopeKey &&
            recentConversationsActiveFilterKey === filterKey;
          const retainedSummaries =
            normalizedOffset === 0 && canRetainUnavailableRows
              ? state.summaries.filter(summary =>
                  data.unavailableTargets?.some(
                    target => summary.sessionContext?.deviceId === target.deviceId
                  ) && !data.summaries.some(fresh => fresh.id === summary.id)
                )
              : [];
          const refreshedSummaries =
            retainedSummaries.length > 0
              ? sortRecentSummaries([...data.summaries, ...retainedSummaries])
              : data.summaries;
          // Refresh the head without requesting or discarding already loaded
          // older pages for the same authorized query.
          const previousBoundary = previousPage?.nextBoundary;
          const headBoundary = data.nextBoundary;
          const preserveOlderPages = normalizedOffset === 0 && canRetainUnavailableRows &&
            data.hasMore && previousBoundary && headBoundary && state.nextOffset > limit &&
            isBeforeRecentBoundary({ id: previousBoundary.id, lastActivity: previousBoundary.activity }, headBoundary);
          const olderRows = preserveOlderPages
            ? state.summaries.filter(summary => isBeforeRecentBoundary(summary, headBoundary))
            : [];
          if (preserveOlderPages) continuation = previousBoundary;
          const retainedDefaults = normalizedOffset === 0 && canRetainUnavailableRows
            ? state.defaultSummaries.filter(summary =>
                data.unavailableTargets?.some(
                  target => summary.sessionContext?.deviceId === target.deviceId
                ) && !data.defaultSummaries?.some(fresh => fresh.id === summary.id)
              )
            : [];
          const mergedSummaries =
            normalizedOffset > 0
              ? [
                  ...state.summaries,
                  ...data.summaries.filter(
                    summary => !state.summaries.some(existing => existing.id === summary.id)
                  ),
                ]
              : shouldPreserveRemoteRows
                ? state.summaries
                : [...refreshedSummaries, ...olderRows.filter(summary =>
                    !refreshedSummaries.some(existing => existing.id === summary.id)
                  )];

          return {
            summaries: mergedSummaries,
            recentHistoryError: recentHistoryWarning(data),
            defaultSummaries: [...(data.defaultSummaries ?? []), ...retainedDefaults],
            totalCount: shouldPreserveRemoteRows
              ? state.totalCount
              : Math.max(data.totalCount + retainedSummaries.length, mergedSummaries.length),
            lastScanTime: data.lastScanTime,
            hasMore: shouldPreserveRemoteRows || preserveOlderPages
              ? state.hasMore
              : data.hasMore ||
                (retainedSummaries.length > 0 && state.hasMore) ||
                data.summaries.length + retainedSummaries.length > limit,
            nextOffset: shouldPreserveRemoteRows || preserveOlderPages
              ? state.nextOffset
              : data.nextOffset,
            loading: false,
          };
        });
        recentConversationsActiveScopeKey = scopeKey;
        recentConversationsActiveFilterKey = filterKey;
        recentConversationsActiveQuery = {
          limit,
          employeeId,
          options: {
            employeeScope: options?.employeeScope,
            remoteAuthUserEmail: options?.remoteAuthUserEmail,
          },
        };
        {
          const snapshot = get();
          const retainedEntry = recentConversationPages.get(cacheKey) ?? cacheEntry;
          retainedEntry.page = {
            summaries: snapshot.summaries,
            defaultSummaries: snapshot.defaultSummaries,
            partialHistory: data.partialHistory,
            accessStatus: data.accessStatus,
            unavailableTargets: data.unavailableTargets,
            totalCount: snapshot.totalCount,
            hasMore: snapshot.hasMore,
            nextOffset: snapshot.nextOffset,
            nextBoundary: continuation,
            lastScanTime: snapshot.lastScanTime,
            targetKey: data.targetKey,
          };
        }

        // Persist for remote scopes so recents survive refresh and show immediately on next load
        // while still fetching fresh in background.
        if (isWorkspaceRemote && !isGlobalRecentChats()) {
          const devId = getRemoteDeviceId() || null;
          const final = get();
          if (devId) {
            persistRemoteRecents(devId, {
              summaries: final.summaries,
              totalCount: final.totalCount,
              hasMore: final.hasMore,
              nextOffset: final.nextOffset,
              lastScanTime: final.lastScanTime,
            });
            console.log('[sessionHistoryStore] persisted remote recents', {
              devId,
              count: final.summaries.length,
            });
          }
        }

        return { success: true };
      } catch (error) {
        const scopeWasCurrent = isScopeCurrent();
        if (isGlobal) {
          const failure = (error ?? {}) as RecentReadFailure;
          const page = cacheEntry.page;
          const retained = page?.summaries.filter(summary =>
            Array.isArray(failure.unavailableTargets)
              ? failure.unavailableTargets.some(target => target.deviceId === summary.sessionContext?.deviceId)
              : failure.status !== 401 && failure.status !== 403
          ) ?? [];
          // A failed refresh must not erase the display cache for still-authorized
          // unavailable devices. Reopening shows these rows while retrying the read.
          cacheEntry.invalidated = true;
          cacheEntry.page = scopeWasCurrent && page && retained.length ? {
            ...page,
            summaries: retained,
            defaultSummaries: page.defaultSummaries?.filter(summary =>
              retained.some(row => row.sessionContext?.deviceId === summary.sessionContext?.deviceId)
            ),
            totalCount: Math.max(retained.length, page.totalCount),
            partialHistory: true,
            accessStatus: failure.accessStatus,
            unavailableTargets: failure.unavailableTargets,
          } : undefined;
        }
        if (recentConversationPages.get(cacheKey) === cacheEntry && !cacheEntry.page) {
          recentConversationPages.delete(cacheKey);
        }
        if (
          !scopeWasCurrent ||
          recentConversationsLastRequestKey !== requestKey ||
          cacheEpoch !== recentConversationCacheEpoch ||
          buildRecentConversationScopeKey(employeeId, options) !== scopeKey
        ) {
          return { success: false, skipped: true };
        }
        if (isRemoteChatMode() && isUnsupportedRemotePublicHistoryError(error)) {
          set(state => ({
            summaries: normalizedOffset > 0 ? state.summaries : [],
            totalCount: normalizedOffset > 0 ? state.totalCount : 0,
            hasMore: false,
            loading: false,
          }));
          return { success: true };
        }
        if (isWorkspaceRemote) {
          recentConversationsLastRequestKey = null;
          const failedRead = (error ?? {}) as RecentReadFailure;
          set(state => {
            const retain = (summary: P1ChatConversationSummary) =>
              Array.isArray(failedRead.unavailableTargets)
                ? failedRead.unavailableTargets.some(target => target.deviceId === summary.sessionContext?.deviceId)
                : failedRead.status !== 401 && failedRead.status !== 403;
            const summaries = state.summaries.filter(retain);
            return {
              summaries,
              defaultSummaries: state.defaultSummaries.filter(retain),
              totalCount: summaries.length ? state.totalCount : 0,
              hasMore: summaries.length > 0 && state.hasMore,
              loading: false,
              recentHistoryError: recentHistoryWarning(failedRead) ?? 'Recent chats could not be loaded.',
            };
          });
          return { success: false, retryAfterMs: transientHistoryRetryMs(error) };
        }
        if (shouldSuppressRemoteHistory()) {
          set(state => ({
            summaries: normalizedOffset > 0 ? state.summaries : [],
            totalCount: normalizedOffset > 0 ? state.totalCount : 0,
            hasMore: false,
            loading: false,
          }));
          return { success: true };
        }
        console.error('Failed to load recent conversations:', error);
        set({ loading: false, recentHistoryError: 'Recent chats could not be loaded.' });
        return { success: false, retryAfterMs: transientHistoryRetryMs(error) };
      } finally {
        const ownsActiveLoad = recentConversationsLoadPromise === cacheEntry.promise;
        cacheEntry.promise = undefined;
        if (ownsActiveLoad) {
          recentConversationsLoadPromise = null;
        }
      }
    })();
    cacheEntry.promise = recentConversationsLoadPromise;

    return recentConversationsLoadPromise;
  },

  loadConversation: async (sessionId: string, employeeId: string) => {
    set({ loading: true });

    try {
      const result = await getRuntimeAPI().getChat(sessionId, employeeId, {
        includeMessages: true,
        includeToolExecutions: true,
        includeFullToolData: false,
        messageLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
        messageOffset: 0,
        toolExecutionLimit: INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
        toolExecutionOffset: 0,
      });
      if (
        isRemoteChatMode() &&
        result &&
        typeof result === 'object' &&
        typeof (result as { sessionOwnerToken?: unknown }).sessionOwnerToken === 'string'
      ) {
        setPublicChatSessionOwnerToken(
          sessionId,
          (result as { sessionOwnerToken: string }).sessionOwnerToken
        );
      }
      const conversation =
        (result as { conversation?: P1ChatConversation; chat?: P1ChatConversation }).conversation ??
        (result as { conversation?: P1ChatConversation; chat?: P1ChatConversation }).chat;
      if (conversation) {
        set({
          currentConversation: conversation,
          loading: false,
        });
      } else {
        console.error('Failed to load conversation:', result);
        set({ loading: false });
      }
    } catch (error) {
      console.error('Failed to load conversation:', error);
      set({ loading: false });
    }
  },

  refreshHistory: async () => {
    try {
      recentConversationsLastRequestKey = null;
      recentConversationsLastRequestAt = 0;
      await get().loadRecentConversations(undefined, undefined, undefined, { force: true });
    } catch (error) {
      console.error('Failed to refresh session history:', error);
    }
  },

  loadPersistedRemoteRecents(deviceId?: string | null) {
    if (isGlobalRecentChats()) return false;
    const persisted = loadPersistedRemoteRecents(deviceId || null);
    if (persisted) {
      set({
        summaries: persisted.summaries,
        totalCount: persisted.totalCount,
        hasMore: persisted.hasMore,
        nextOffset: persisted.nextOffset,
        lastScanTime: persisted.lastScanTime,
      });
      return true;
    }
    return false;
  },

  clearCurrentConversation: () => {
    set({ currentConversation: null });
  },
}));

// NOTE: Auto-refresh polling was removed. Session history is now refreshed via
// SSE events from the sseSubscriptionManager when sessions start, stop, or change.
// See sseSubscriptionManager.ts requestRecentHistoryRefresh() which calls
// loadRecentConversations() in response to history_refresh events.
