import {
  createPublicApiClient,
  type PublicApiDeviceListResponse,
} from '@aglit-ai/public-api-client';
import {
  P1ChatConversation,
  P1ChatConversationSummary,
  RuntimeApiEndpoint,
  requestRuntimeApi,
} from '@aglit-ai/types';
import { create } from 'zustand';

import { RemoteRequestGate } from '../utils/remoteRequestGate';

import { getRuntimeAPI } from '../api/runtime-api';
import {
  getRemoteDeviceId,
  getRemotePublicApiAuthHeaders,
  isRemoteAccessAuthReady,
  setPublicChatSessionOwnerToken,
} from '../config/api';
import { getRemoteRuntime } from '../config/remote-runtime';
import {
  INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
  INITIAL_SESSION_HISTORY_PAGE_SIZE,
} from '../constants/sessionHistoryPagination';
import { resolveConversationDisplayTitle } from '../utils/conversationDisplayTitle';
import { getRemoteScopedReferenceIdFromUrl } from '../utils/remoteScopedNavigation';
import { useProviderSettingsStore } from './providerSettingsStore';
import { useRemoteScopeStore } from './remoteScopeStore';
import { useRemoteBootstrapStore } from './remoteBootstrapStore';

type LoadRecentConversationsResult = {
  success: boolean;
  skipped?: boolean;
};

const recentDeviceRequests = new RemoteRequestGate();

let recentConversationsLoadPromise: Promise<LoadRecentConversationsResult> | null = null;
let recentConversationsLastRequestKey: string | null = null;
let recentConversationsLastRequestAt = 0;
let recentConversationsActiveScopeKey: string | null = null;
let recentConversationsRequestGeneration = 0;
const RECENT_CONVERSATIONS_REQUEST_DEDUPE_MS = 750;
const RECENT_CONVERSATIONS_MEMORY_CACHE_MS = 30000;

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
  employeeScope?: { deviceId: string; workspaceId?: string | null };
  /** Optional "chats only from this user" query; omitted by default. */
  remoteAuthUserEmail?: string;
  force?: boolean;
};

interface SessionHistoryState {
  summaries: P1ChatConversationSummary[];
  defaultSummaries: P1ChatConversationSummary[];
  currentConversation: P1ChatConversation | null;
  loading: boolean;
  lastScanTime: Date | null;
  totalCount: number;
  hasMore: boolean;
  loadRecentConversations: (
    limit?: number,
    agentId?: string,
    offset?: number,
    options?: LoadRecentConversationsOptions
  ) => Promise<LoadRecentConversationsResult>;
  loadConversation: (sessionId: string, agentId: string) => Promise<void>;
  refreshHistory: () => Promise<void>;
  clearCurrentConversation: () => void;
  loadPersistedRemoteRecents: (deviceId?: string | null, workspaceId?: string | null) => boolean;
}

type RemoteSummaryLike = {
  id?: string;
  agentId?: string;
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
  return typeof window !== 'undefined' && getRemoteRuntime().enabled;
};

const normalizeRemoteAuthUserEmailFilter = (value?: string | null): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return trimmed.length > 0 ? trimmed : undefined;
};

const resolveRemoteWorkspaceId = (): string | null => {
  const scopedWorkspaceId = useRemoteScopeStore.getState().workspaceId;
  if (typeof scopedWorkspaceId === 'string' && scopedWorkspaceId.trim().length > 0) {
    return scopedWorkspaceId.trim();
  }
  const urlWorkspaceId = getRemoteScopedReferenceIdFromUrl();
  return typeof urlWorkspaceId === 'string' && urlWorkspaceId.trim().length > 0
    ? urlWorkspaceId.trim()
    : null;
};

const hasUsableRemoteWorkspaceAuth = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  if (!resolveRemoteWorkspaceId()) {
    return true;
  }
  const remoteScopeAuthReady = useRemoteScopeStore.getState().authReady;
  return remoteScopeAuthReady || isRemoteAccessAuthReady();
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

const REMOTE_RECENTS_STORAGE_KEY_PREFIX = 'aglit-remote-recents-';

function getRemoteRecentsStorageKey(deviceId: string | null, workspaceId: string | null): string {
  const d = deviceId ? deviceId.trim() : '';
  const w = workspaceId ? workspaceId.trim() : '';
  return `${REMOTE_RECENTS_STORAGE_KEY_PREFIX}${d}:${w}`;
}

function persistRemoteRecents(
  deviceId: string | null,
  workspaceId: string | null,
  data: {
    summaries: P1ChatConversationSummary[];
    totalCount: number;
    hasMore: boolean;
    lastScanTime: Date | null;
  }
) {
  if (!deviceId && !workspaceId) return;
  const key = getRemoteRecentsStorageKey(deviceId, workspaceId);
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        summaries: data.summaries,
        totalCount: data.totalCount,
        hasMore: data.hasMore,
        lastScanTime: data.lastScanTime ? data.lastScanTime.toISOString() : null,
        savedAt: Date.now(),
      })
    );
  } catch {
    // ignore quota or other storage errors
  }
}

function loadPersistedRemoteRecents(
  deviceId: string | null,
  workspaceId: string | null
): {
  summaries: P1ChatConversationSummary[];
  totalCount: number;
  hasMore: boolean;
  lastScanTime: Date | null;
} | null {
  if (!deviceId && !workspaceId) return null;
  const key = getRemoteRecentsStorageKey(deviceId, workspaceId);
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
    agentId: typeof summary.agentId === 'string' ? summary.agentId : 'root-agent',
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
  return isRemoteChatMode() && bootstrap.remoteAuthenticated && bootstrap.remoteAuthResolved;
};

// Query the full account inventory; the header intentionally narrows its selector to the
// current employee. Every history request still crosses scoped authorization independently.
const recentChatTargets = async () => {
  const client = createPublicApiClient({
    baseUrl: window.location.origin,
    credentials: 'include',
    resolveHeaders: getRemotePublicApiAuthHeaders,
  });
  const inventory = (await client.invoke('/users/me/devices', {})) as PublicApiDeviceListResponse;
  if (!inventory?.success || !Array.isArray(inventory.devices)) {
    throw new Error('Accessible devices could not be loaded');
  }
  return inventory.devices.flatMap<{ deviceId: string; workspaceId: string | null }>(device => {
    if (device.enabled === false || !device.deviceId) return [];
    const workspaces = device.managedWorkspaces?.filter(workspace => workspace.workspaceId) ?? [];
    return workspaces.length
      ? workspaces.map(workspace => ({
          deviceId: device.deviceId,
          workspaceId: workspace.workspaceId!,
        }))
      : [{ deviceId: device.deviceId, workspaceId: null }];
  });
};

const loadRecentConversationSummaries = async (
  limit: number,
  agentId?: string,
  offset?: number,
  options?: LoadRecentConversationsOptions
): Promise<{
  summaries: P1ChatConversationSummary[];
  defaultSummaries?: P1ChatConversationSummary[];
  totalCount: number;
  lastScanTime: Date | null;
  hasMore: boolean;
}> => {
  if (shouldSuppressRemoteHistory()) {
    return {
      summaries: [],
      totalCount: 0,
      lastScanTime: null,
      hasMore: false,
    };
  }
  const isRemote = isRemoteChatMode();
  const workspaceId = isRemote ? resolveRemoteWorkspaceId() : null;
  if (workspaceId && !hasUsableRemoteWorkspaceAuth()) {
    return {
      summaries: [],
      totalCount: 0,
      lastScanTime: null,
      hasMore: false,
    };
  }
  const showHiddenChats = useProviderSettingsStore.getState().showHiddenChats;
  const normalizedOffset = Math.max(0, offset ?? 0);
  const normalizedAgentId =
    typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
  const remoteAuthUserEmail = normalizeRemoteAuthUserEmailFilter(options?.remoteAuthUserEmail);
  if (isGlobalRecentChats()) {
    const targets = (await recentChatTargets()).filter(
      target =>
        !options?.employeeScope ||
        (target.deviceId === options.employeeScope.deviceId &&
          (!options.employeeScope.workspaceId ||
            target.workspaceId === options.employeeScope.workspaceId))
    );
    if (!targets.length)
      return { summaries: [], totalCount: 0, hasMore: false, lastScanTime: new Date() };
    const results = await Promise.allSettled(
      targets.map(target =>
        recentDeviceRequests.run(
          JSON.stringify([
            target,
            useRemoteBootstrapStore.getState().remoteAccountLabel,
            normalizedOffset,
            limit,
            normalizedAgentId,
            remoteAuthUserEmail,
            showHiddenChats,
            getRemotePublicApiAuthHeaders(),
          ]),
          async () => {
            const response = await requestRuntimeApi({
              baseUrl: window.location.origin,
              context: 'remote',
              endpoint: RuntimeApiEndpoint.LIST_CHATS,
              params: {},
              query: {
                limit: normalizedOffset + limit,
                offset: 0,
                agentId: normalizedAgentId,
                remoteAuthUserEmail,
                deviceId: target.deviceId,
                workspaceId: target.workspaceId,
                ...(showHiddenChats ? { includeHidden: true } : {}),
              },
              headers: getRemotePublicApiAuthHeaders(),
              credentials: 'include',
              signal: AbortSignal.timeout(12000),
            });
            if (!response.ok) throw new Error(`Recent chats unavailable (${response.status})`);
            const data = (await response.json()) as {
              summaries?: RemoteSummaryLike[];
              defaultSummaries?: RemoteSummaryLike[];
              totalCount?: number;
              hasMore?: boolean;
            };
            if (!Array.isArray(data.summaries))
              throw new Error('Recent chat summaries unavailable');
            return {
              ...data,
              defaultSummaries: (data.defaultSummaries ?? [])
                .map(item =>
                  normalizeSummary({
                    ...item,
                    sessionContext: {
                      ...item.sessionContext,
                      deviceId: target.deviceId,
                      workspaceId:
                        target.workspaceId ??
                        (item.sessionContext as Record<string, unknown> | undefined)?.workspaceId,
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
                      deviceId: target.deviceId,
                      workspaceId:
                        target.workspaceId ??
                        (item.sessionContext as Record<string, unknown> | undefined)?.workspaceId,
                    },
                  })
                )
                .filter((item): item is P1ChatConversationSummary => Boolean(item)),
            };
          }
        )
      )
    );
    const pages = results.flatMap(result => (result.status === 'fulfilled' ? [result.value] : []));
    if (!pages.length) throw new Error('Recent chats could not be loaded from accessible devices');
    const summaries = pages
      .flatMap(page => page.summaries)
      .filter(summary => !isInternalHiddenConversationId(summary.id))
      .sort((a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime());
    return {
      summaries: summaries.slice(normalizedOffset, normalizedOffset + limit),
      defaultSummaries: pages.flatMap(page => page.defaultSummaries),
      totalCount: pages.reduce(
        (count, page) => count + (page.totalCount ?? page.summaries.length),
        0
      ),
      hasMore: summaries.length > normalizedOffset + limit || pages.some(page => page.hasMore),
      lastScanTime: new Date(),
    };
  }
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(normalizedOffset),
    ...(normalizedAgentId ? { agentId: normalizedAgentId } : {}),
    ...(showHiddenChats ? { includeHidden: 'true' } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(remoteAuthUserEmail ? { remoteAuthUserEmail } : {}),
  });
  const data = (await recentDeviceRequests.run(
    JSON.stringify([
      buildRecentConversationScopeKey(),
      query.toString(),
      getRemotePublicApiAuthHeaders(),
    ]),
    () =>
      getRuntimeAPI().fetchJson<{
        success?: boolean;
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

  const sourceItems = Array.isArray(data.summaries)
    ? data.summaries
    : Array.isArray(data.conversations)
      ? data.conversations
      : Array.isArray(data.chats)
        ? data.chats
        : [];
  if (isRemoteChatMode() && !workspaceId) {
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

  return {
    summaries,
    defaultSummaries: (data.defaultSummaries ?? [])
      .map(item => normalizeSummary(item))
      .filter(
        (item): item is P1ChatConversationSummary =>
          Boolean(item) && !isInternalHiddenConversationId(item?.id)
      ),
    totalCount: typeof data.totalCount === 'number' ? data.totalCount : summaries.length,
    lastScanTime: data.lastScanTime ? new Date(data.lastScanTime) : null,
    hasMore:
      typeof data.hasMore === 'boolean'
        ? data.hasMore
        : typeof data.totalCount === 'number'
          ? normalizedOffset + summaries.length < data.totalCount
          : false,
  };
};

const buildRecentConversationRequestKey = (
  limit: number,
  agentId?: string,
  offset?: number,
  options?: LoadRecentConversationsOptions
): string => {
  const isRemote = isRemoteChatMode();
  const workspaceId = isRemote ? resolveRemoteWorkspaceId() : null;
  const deviceId = isRemote ? getRemoteDeviceId() : null;
  const showHiddenChats = useProviderSettingsStore.getState().showHiddenChats;
  return JSON.stringify({
    account: useRemoteBootstrapStore.getState().remoteAccountLabel,
    global: isGlobalRecentChats(),
    limit,
    employeeScope: options?.employeeScope ?? null,
    offset: offset ?? 0,
    agentId: agentId ?? null,
    showHiddenChats,
    deviceId: isGlobalRecentChats() ? null : (deviceId ?? null),
    workspaceId: isGlobalRecentChats() ? null : (workspaceId ?? null),
    remoteAuthUserEmail: normalizeRemoteAuthUserEmailFilter(options?.remoteAuthUserEmail) ?? null,
  });
};

const buildRecentConversationScopeKey = (
  agentId?: string,
  options?: LoadRecentConversationsOptions
): string => {
  const isRemote = isRemoteChatMode();
  return JSON.stringify({
    remote: isRemote,
    agentId: agentId ?? null,
    employeeScope: options?.employeeScope ?? null,
    account: useRemoteBootstrapStore.getState().remoteAccountLabel,
    global: isGlobalRecentChats(),
    deviceId: isRemote && !isGlobalRecentChats() ? (getRemoteDeviceId() ?? null) : null,
    workspaceId: isRemote && !isGlobalRecentChats() ? resolveRemoteWorkspaceId() : null,
  });
};

export const useSessionHistoryStore = create<SessionHistoryState>((set, get) => ({
  summaries: [],
  defaultSummaries: [],
  currentConversation: null,
  loading: false,
  lastScanTime: null,
  totalCount: 0,
  hasMore: true,

  loadRecentConversations: async (
    limit = 10,
    agentId?: string,
    offset?: number,
    options?: LoadRecentConversationsOptions
  ) => {
    const isWorkspaceRemote = Boolean(resolveRemoteWorkspaceId());
    if (isWorkspaceRemote && !hasUsableRemoteWorkspaceAuth()) {
      recentConversationsLastRequestKey = null;
      return { success: false, skipped: true };
    }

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
      const wsId = resolveRemoteWorkspaceId();
      const devId = getRemoteDeviceId() || null;
      if (devId || wsId) {
        const seeded = loadPersistedRemoteRecents(devId, wsId); // the helper, not the action
        if (seeded && seeded.summaries.length > 0) {
          set({
            summaries: seeded.summaries,
            totalCount: seeded.totalCount,
            hasMore: seeded.hasMore,
            lastScanTime: seeded.lastScanTime,
          });
          recentConversationsActiveScopeKey = buildRecentConversationScopeKey();
          console.log(
            '[sessionHistoryStore] auto-seeded remote recents on loadRecent (before fetch)',
            {
              devId,
              wsId,
              count: seeded.summaries.length,
            }
          );
        }
      }
    }

    if (recentConversationsLoadPromise && normalizedOffset > 0) {
      return recentConversationsLoadPromise;
    }

    const requestKey = buildRecentConversationRequestKey(limit, agentId, normalizedOffset, options);
    const scopeKey = buildRecentConversationScopeKey(agentId, options);
    if (recentConversationsLoadPromise && recentConversationsLastRequestKey === requestKey) {
      return recentConversationsLoadPromise;
    }
    const now = Date.now();
    // Reuse the scoped in-memory cache on every surface, including remote workspaces.
    // SSE invalidation and explicit force refreshes remain authoritative, while opening
    // another header or mini-chat surface no longer repeats the same history request.
    const isMemoryCacheSkippable =
      normalizedOffset === 0 &&
      options?.force !== true &&
      get().summaries.length > 0 &&
      recentConversationsLastRequestKey === requestKey &&
      recentConversationsActiveScopeKey === scopeKey &&
      now - recentConversationsLastRequestAt < RECENT_CONVERSATIONS_MEMORY_CACHE_MS;
    if (isMemoryCacheSkippable) {
      return { success: true, skipped: true };
    }
    if (
      recentConversationsLastRequestKey === requestKey &&
      now - recentConversationsLastRequestAt < RECENT_CONVERSATIONS_REQUEST_DEDUPE_MS
    ) {
      return { success: true, skipped: true };
    }
    recentConversationsLastRequestKey = requestKey;
    recentConversationsLastRequestAt = now;
    const requestGeneration = ++recentConversationsRequestGeneration;
    const isCurrentRequest = () =>
      requestGeneration === recentConversationsRequestGeneration &&
      recentConversationsLastRequestKey === requestKey &&
      buildRecentConversationScopeKey(agentId, options) === scopeKey;

    recentConversationsLoadPromise = (async () => {
      set({
        loading: true,
        ...(recentConversationsActiveScopeKey !== scopeKey
          ? { summaries: [], defaultSummaries: [], totalCount: 0 }
          : {}),
      });
      try {
        const data = await loadRecentConversationSummaries(
          limit,
          agentId,
          normalizedOffset,
          options
        );
        // The same query can overlap across SSE refreshes. Query identity alone
        // cannot distinguish an older response from the latest request.
        if (!isCurrentRequest()) {
          return { success: false, skipped: true };
        }
        // Only an accepted network response can update lifecycle state. Persisted recents
        // remain a display cache; opening a dialog must not replay them as live status.
        const { useSessionStreamingStore } = await import('./sessionStreamingStore');
        if (!isCurrentRequest()) return { success: false, skipped: true };
        useSessionStreamingStore.getState().reconcileHistorySummaries(data.summaries);
        set(state => {
          const shouldPreserveRemoteRows =
            isWorkspaceRemote &&
            !isGlobalRecentChats() &&
            normalizedOffset === 0 &&
            data.summaries.length === 0 &&
            state.summaries.length > 0 &&
            recentConversationsActiveScopeKey === scopeKey;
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
                : data.summaries;

          return {
            summaries: mergedSummaries,
            defaultSummaries: data.defaultSummaries ?? [],
            totalCount: shouldPreserveRemoteRows ? state.totalCount : data.totalCount,
            lastScanTime: data.lastScanTime,
            hasMore: shouldPreserveRemoteRows ? state.hasMore : data.hasMore,
            loading: false,
          };
        });
        recentConversationsActiveScopeKey = scopeKey;

        // Persist for remote scopes so recents survive refresh and show immediately on next load
        // while still fetching fresh in background.
        if (isWorkspaceRemote && !isGlobalRecentChats()) {
          const wsId = resolveRemoteWorkspaceId();
          const devId = getRemoteDeviceId() || null;
          const final = get();
          if (devId || wsId) {
            persistRemoteRecents(devId, wsId, {
              summaries: final.summaries,
              totalCount: final.totalCount,
              hasMore: final.hasMore,
              lastScanTime: final.lastScanTime,
            });
            console.log('[sessionHistoryStore] persisted remote recents', {
              devId,
              wsId,
              count: final.summaries.length,
            });
          }
        }

        return { success: true };
      } catch (error) {
        if (!isCurrentRequest()) {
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
          set(state => ({
            summaries: state.summaries,
            totalCount: state.totalCount,
            hasMore: state.hasMore,
            loading: false,
          }));
          return { success: false };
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
        set({ loading: false });
        return { success: false };
      } finally {
        if (requestGeneration === recentConversationsRequestGeneration) {
          recentConversationsLoadPromise = null;
        }
      }
    })();

    return recentConversationsLoadPromise;
  },

  loadConversation: async (sessionId: string, agentId: string) => {
    set({ loading: true });

    try {
      const result = await getRuntimeAPI().getChat(sessionId, agentId, {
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

  loadPersistedRemoteRecents(deviceId?: string | null, workspaceId?: string | null) {
    if (isGlobalRecentChats()) return false;
    const persisted = loadPersistedRemoteRecents(deviceId || null, workspaceId || null);
    if (persisted) {
      set({
        summaries: persisted.summaries,
        totalCount: persisted.totalCount,
        hasMore: persisted.hasMore,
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
