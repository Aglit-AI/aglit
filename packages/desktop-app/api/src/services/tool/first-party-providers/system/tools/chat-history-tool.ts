import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import {
  CallToolResult,
  ConversationSummary,
  P1ChatInput,
  SessionConversation,
  SessionPausedAction,
} from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '@aglit-ai/runtime-api/node/conversations/app-scheme';

import { ConversationSearchService } from '../../../../chat/conversation-search-service';
import { chatChecklist } from '../../../../chat/chat-checklist';
import { SessionTodoService } from '../../../../chat/session-todo-service';
import { ChatHistoryService } from '../../../../chat/chat-history-service';
import { readModelUsage, withLatestTurnFailures } from '../../../../task/task-session-lifecycle';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { hydrateNativeConversation, listNativeEmployeeConversations, resolveNativeSessionHistory } from '../../../../provider/codex-session-history';
import { getActiveProviderInvocations } from '../../../../chat/chat-orchestrator-service';
import {
  buildActiveSessionStateMap,
  resolveTodoAwareExecutionStatus,
  serializeRecentConversationSummaries,
  serializeRecentConversationSummary,
  type ConversationExecutionStatus,
} from '@aglit-ai/runtime-api/node/conversations/recent-conversation-summary';
import { DurableTaskRuntimeStore } from '../../../../../runtime/desktop-task-runtime';
import { stripPastedTags } from '@aglit-ai/runtime-api/node/conversations/history-text-utils';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { desktopTeamExtension, TEAM_UNAVAILABLE_MESSAGE } from '../../../../../edition';

type ChatHistoryAction =
  | 'list'
  | 'get'
  | 'search'
  | 'rename'
  | 'add_participant'
  | 'remove_participant'
  | 'delete'
  | 'delete_all'
  | 'refresh'
  | 'errors';
type ChatHistoryInput = Extract<P1ChatInput, { action: ChatHistoryAction }>;
type ChatListInput = Extract<P1ChatInput, { action: 'list' }>;
type ChatGetInput = Extract<P1ChatInput, { action: 'get' }>;
type ChatSearchInput = Extract<P1ChatInput, { action: 'search' }>;
type ChatRenameInput = Extract<P1ChatInput, { action: 'rename' }>;
type ChatAddParticipantInput = Extract<P1ChatInput, { action: 'add_participant' }>;
type ChatRemoveParticipantInput = Extract<P1ChatInput, { action: 'remove_participant' }>;
type ChatDeleteInput = Extract<P1ChatInput, { action: 'delete' }>;
type ChatRefreshInput = Extract<P1ChatInput, { action: 'refresh' }>;
type ChatErrorsInput = Extract<P1ChatInput, { action: 'errors' }>;

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

type ToolExecutionError = {
  toolName: string;
  timestamp: string;
  arguments: Record<string, unknown>;
  result: unknown;
  metadata?: Record<string, unknown>;
};

const toIsoString = (value: unknown): string | undefined => {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  return undefined;
};

const normalizePausedAction = (action?: SessionPausedAction | null) => {
  if (!action) {
    return undefined;
  }
  return {
    id: action.id,
    type: action.type,
    status: action.status,
    createdAt: toIsoString(action.createdAt) ?? new Date().toISOString(),
    ...(action.updatedAt ? { updatedAt: toIsoString(action.updatedAt) ?? undefined } : {}),
    employeeId: action.employeeId,
    ...(action.sessionId ? { sessionId: action.sessionId } : {}),
    ...(action.tool
      ? {
          tool: {
            name: action.tool.name,
            presentation: action.tool.presentation,
            arguments: action.tool.arguments ?? {},
          },
        }
      : {}),
    ...(action.message ? { message: action.message } : {}),
    // History hydration must preserve the original pending question and choices,
    // just like the live paused-action event used by suggested replies.
    ...(action.userInputRequest ? { userInputRequest: action.userInputRequest } : {}),
    ...(action.approvalResource ? { approvalResource: action.approvalResource } : {}),
  };
};

const readStringList = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return Array.from(
      new Set(
        value
          .map(item => (typeof item === 'string' ? stripPastedTags(item).trim() : ''))
          .filter(Boolean)
      )
    );
  }
  if (typeof value === 'string') {
    return Array.from(
      new Set(
        value
          .split(',')
          .map(item => stripPastedTags(item).trim())
          .filter(Boolean)
      )
    );
  }
  return [];
};

const persistSessionTags = async (
  sessionPath: string | undefined,
  tags: string[]
): Promise<void> => {
  if (!sessionPath || tags.length === 0) {
    return;
  }
  const configPath = path.join(sessionPath, 'session-config.json');
  let config: Record<string, unknown> = {};
  try {
    const raw = await fsPromises.readFile(configPath, 'utf-8');
    config = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    config = {};
  }
  const now = new Date().toISOString();
  config.tags = tags;
  config.categories = tags;
  config.updatedAt = now;
  if (!config.createdAt) {
    config.createdAt = now;
  }
  await fsPromises.mkdir(sessionPath, { recursive: true });
  await fsPromises.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf-8');
};

const normalizeSummary = (
  conversation: SessionConversation,
  activeEntry?: {
    status: 'active' | 'paused' | 'stopped' | 'ended';
    hasPendingApproval: boolean;
    executionStatus: ConversationExecutionStatus;
    blockingReason?: string;
  }
) => {
  const pausedAction = normalizePausedAction(conversation.pausedAction ?? undefined);
  const hasPendingApproval = activeEntry?.hasPendingApproval ?? false;

  let status: 'active' | 'paused' | 'completed' = 'completed';
  if (activeEntry?.status === 'active') {
    status = 'active';
  } else if (activeEntry?.status === 'paused') {
    status = 'paused';
  }
  // Same rule as the Codex history path: open todos mean the turn stopped short.
  const { executionStatus, unfinished, failureReason } = resolveTodoAwareExecutionStatus(
    activeEntry?.executionStatus ?? 'completed',
    conversation.sessionContext as Record<string, unknown> | undefined
  );
  if (unfinished || failureReason) status = 'paused';

  const sanitizedTitle =
    stripPastedTags(conversation.title || '').trim() ||
    conversation.title ||
    `Session ${conversation.id.split('-').pop()}`;

  const visibleMessages = conversation.messages?.filter(message => message?.hidden !== true) ?? [];
  const visibleToolExecutions = conversation.toolExecutions ?? [];
  const sessionContext = conversation.sessionContext ?? {};
  const lastMessageActivity = toIsoString(
    (sessionContext as Record<string, unknown>).lastMessageActivity
  );

  // Extract messageCount from visible messages array
  const messageCount = visibleMessages.length;

  // Extract toolExecutionCount from visible tool executions array (fallback to sessionContext)
  const toolExecutionCount =
    visibleToolExecutions.length > 0
      ? visibleToolExecutions.length
      : typeof sessionContext.totalToolCalls === 'number'
        ? sessionContext.totalToolCalls
        : 0;

  // Check if any visible tool execution has an error (fallback to sessionContext)
  const hasErrors =
    visibleToolExecutions.some((te: any) => te.isError === true) ||
    sessionContext.hasError === true;

  // Extract preview from first visible user message, fallback to lastDialogContent
  const preview =
    visibleMessages.find((m: any) => m.role === 'user')?.content?.substring(0, 200) ??
    (typeof (sessionContext as any).firstUserMessage === 'string'
      ? (sessionContext as any).firstUserMessage.substring(0, 200)
      : undefined) ??
    (typeof sessionContext.lastDialogContent === 'string'
      ? sessionContext.lastDialogContent.substring(0, 200)
      : undefined);

  return {
    id: conversation.id,
    employeeId: conversation.employeeId,
    agentName: conversation.agentName,
    title: sanitizedTitle,
    lastActivity: toIsoString(conversation.lastActivity) ?? new Date().toISOString(),
    ...(lastMessageActivity ? { lastMessageActivity } : {}),
    messageCount,
    toolExecutionCount,
    hasErrors: Boolean(failureReason) || hasErrors,
    ...(failureReason ? { blockingReason: failureReason } : {}),
    ...(hasPendingApproval ? { hasPendingApproval } : {}),
    ...(pausedAction ? { pausedAction } : {}),
    ...(executionStatus === 'blocked' && activeEntry?.blockingReason
      ? { blockingReason: activeEntry.blockingReason }
      : {}),
    ...(preview ? { preview } : {}),
    status,
    executionStatus,
    sessionContext: { ...(conversation.sessionContext ?? {}), executionStatus,
      ...(failureReason ? { providerTurnError: failureReason } : {}) },
  };
};

const TOOL_USE_PREVIEW_SCAN_LIMIT = 40;
const PREVIEW_IMAGE_EXTENSION_REGEX = /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i;
const PREVIEW_NON_IMAGE_HINTS = [
  '/terminal-assets/',
  '/terminals/',
  '.ansi',
  '.txt',
  '.log',
  '.json',
  '.md',
  '.html',
  '.pdf',
];
type ToolUsePreviewMetadata = {
  framePath?: string;
  isRespondToUser: boolean;
  respondToUserProofExecutionId?: string;
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const pickNonEmptyString = (...candidates: unknown[]): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
};

const decodeUriComponentSafe = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const resolveSessionPathBaseRoot = (sessionPath: string): string | undefined => {
  const normalized = path.resolve(sessionPath).replace(/\\/g, '/');
  const match = normalized.match(/^(.*)\/agents\/[^/]+\/sessions\/[^/]+$/);
  return match?.[1];
};

const resolvePreviewCandidateToLocalPath = (
  rawPath: string,
  sessionPath: string
): string | undefined => {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return undefined;
  }

  if (trimmed.startsWith('/session-assets/')) {
    const sessionAssetsMatch = trimmed.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
    if (!sessionAssetsMatch) {
      return undefined;
    }
    const [, encodedEmployeeId, encodedSessionId, encodedRest] = sessionAssetsMatch;
    const baseRoot = resolveSessionPathBaseRoot(sessionPath);
    if (!baseRoot) {
      return undefined;
    }
    const restSegments = encodedRest
      .split('/')
      .filter(Boolean)
      .map(segment => decodeUriComponentSafe(segment));
    return employeeStoragePath(baseRoot, decodeUriComponentSafe(encodedEmployeeId), 'sessions', decodeUriComponentSafe(encodedSessionId), ...restSegments);
  }

  if (isAnySessionAssetUri(trimmed)) {
    const stripped = stripAnySessionAssetScheme(trimmed);
    if (!stripped) {
      return undefined;
    }
    const uriMatch = stripped.match(/^agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
    if (!uriMatch) {
      return undefined;
    }
    const [, encodedEmployeeId, encodedSessionId, encodedRest] = uriMatch;
    const baseRoot = resolveSessionPathBaseRoot(sessionPath);
    if (!baseRoot) {
      return undefined;
    }
    const restSegments = encodedRest
      .split('/')
      .filter(Boolean)
      .map(segment => decodeUriComponentSafe(segment));
    return employeeStoragePath(baseRoot, decodeUriComponentSafe(encodedEmployeeId), 'sessions', decodeUriComponentSafe(encodedSessionId), ...restSegments);
  }

  if (path.isAbsolute(trimmed)) {
    return trimmed;
  }

  if (!trimmed.startsWith('/')) {
    return path.join(sessionPath, trimmed.replace(/^\.?\/*/, ''));
  }

  return undefined;
};

const pathExistsAsFile = async (filePath: string): Promise<boolean> => {
  try {
    const stats = await fsPromises.stat(filePath);
    return stats.isFile();
  } catch {
    return false;
  }
};

const resolveValidatedPreviewFramePath = async (
  rawPath: string | undefined,
  sessionPath: string
): Promise<string | undefined> => {
  if (!isRenderablePreviewFramePath(rawPath)) {
    return undefined;
  }
  const trimmed = rawPath?.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^data:image\//i.test(trimmed) || /^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const localPath = resolvePreviewCandidateToLocalPath(trimmed, sessionPath);
  if (!localPath) {
    return undefined;
  }
  if (!(await pathExistsAsFile(localPath))) {
    return undefined;
  }
  return trimmed;
};

const isRenderablePreviewFramePath = (value?: string | null): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (/^data:image\//i.test(trimmed)) {
    return true;
  }
  const normalized = trimmed.split('#')[0]?.split('?')[0]?.toLowerCase() ?? trimmed.toLowerCase();
  if (!normalized) {
    return false;
  }
  if (PREVIEW_IMAGE_EXTENSION_REGEX.test(normalized)) {
    return true;
  }
  if (PREVIEW_NON_IMAGE_HINTS.some(hint => normalized.includes(hint))) {
    return false;
  }
  return (
    normalized.includes('/live-stream/') &&
    (normalized.includes('/frame') || normalized.includes('/frames/'))
  );
};

const parseToolUsePreviewMetadata = (
  parsedToolUse: Record<string, unknown>
): ToolUsePreviewMetadata => {
  const request = asRecord(parsedToolUse.request);
  const requestArguments = asRecord(request?.arguments);
  const requestToolName = pickNonEmptyString(request?.toolName);
  const action = pickNonEmptyString(requestArguments?.action);
  const hasFinalMessage = typeof requestArguments?.finalMessage === 'string';
  const isRespondToUser =
    requestToolName === 'p1_system' && (action === 'respond_to_user' || hasFinalMessage);

  const response = asRecord(parsedToolUse.response);
  const responseMeta = asRecord(response?._meta);
  const afterFrame = asRecord(responseMeta?.afterFrame);
  const latestFrame = asRecord(responseMeta?.latestFrame);
  const frame = asRecord(responseMeta?.frame);
  const visualFrame = asRecord(responseMeta?.visualFrame);
  const rawFramePath = pickNonEmptyString(
    afterFrame?.path,
    latestFrame?.path,
    frame?.path,
    visualFrame?.path,
    responseMeta?.latestFramePath,
    responseMeta?.framePath,
    responseMeta?.screenshotPath,
    responseMeta?.thumbnailPath,
    responseMeta?.sessionAssetUri
  );
  const framePath = isRenderablePreviewFramePath(rawFramePath) ? rawFramePath : undefined;

  const respondToUserProofExecutionId = isRespondToUser
    ? pickNonEmptyString(requestArguments?.toolExecutionId, requestArguments?.tool_execution_id)
    : undefined;

  return {
    framePath,
    isRespondToUser,
    respondToUserProofExecutionId,
  };
};

const resolveSummaryPreviewFramePath = async (sessionPath: string): Promise<string | undefined> => {
  const toolUsePath = path.join(sessionPath, 'tool-use');
  let entries: string[];
  try {
    entries = await fsPromises.readdir(toolUsePath);
  } catch {
    return undefined;
  }

  const jsonEntries = entries
    .filter(entry => entry.endsWith('.json'))
    .sort()
    .reverse();
  if (jsonEntries.length === 0) {
    return undefined;
  }

  const parseCache = new Map<string, ToolUsePreviewMetadata | null>();
  const parseToolUseFile = async (fileName: string): Promise<ToolUsePreviewMetadata | null> => {
    if (parseCache.has(fileName)) {
      return parseCache.get(fileName) ?? null;
    }

    const filePath = path.join(toolUsePath, fileName);
    try {
      const raw = await fsPromises.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const metadata = parseToolUsePreviewMetadata(parsed);
      parseCache.set(fileName, metadata);
      return metadata;
    } catch {
      parseCache.set(fileName, null);
      return null;
    }
  };

  let latestRespondFramePath: string | undefined;
  let respondToUserProofExecutionId: string | undefined;
  for (const fileName of jsonEntries.slice(0, TOOL_USE_PREVIEW_SCAN_LIMIT)) {
    const metadata = await parseToolUseFile(fileName);
    if (!metadata) {
      continue;
    }
    if (!metadata.isRespondToUser) {
      continue;
    }
    if (!latestRespondFramePath && metadata.framePath) {
      latestRespondFramePath = await resolveValidatedPreviewFramePath(
        metadata.framePath,
        sessionPath
      );
    }
    if (!respondToUserProofExecutionId && metadata.respondToUserProofExecutionId) {
      respondToUserProofExecutionId = metadata.respondToUserProofExecutionId;
    }
    if (latestRespondFramePath && respondToUserProofExecutionId) {
      break;
    }
  }

  if (respondToUserProofExecutionId) {
    const proofFileName = jsonEntries.find(name =>
      name.endsWith(`_${respondToUserProofExecutionId}.json`)
    );
    if (proofFileName) {
      const proofMetadata = await parseToolUseFile(proofFileName);
      if (proofMetadata?.framePath) {
        const validatedProofPath = await resolveValidatedPreviewFramePath(
          proofMetadata.framePath,
          sessionPath
        );
        if (validatedProofPath) {
          return validatedProofPath;
        }
      }
    }
  }

  if (latestRespondFramePath) {
    return latestRespondFramePath;
  }

  // Summary thumbnails are durable user-facing proof, not a replay of whichever browser or
  // desktop frame happened to be captured last. Live stream frames and screenshot manifests stay
  // available to their scoped stream/tool surfaces but must not become unrelated chat artwork.
  return undefined;
};

const normalizeConversation = (conversation: SessionConversation) => {
  const messages = (conversation.messages ?? []).map(message => ({
    role: message.role,
    content: message.content,
    timestamp: toIsoString(message.timestamp) ?? new Date().toISOString(),
    ...(message.sessionId ? { sessionId: message.sessionId } : {}),
    ...(message.toolUseId ? { toolUseId: message.toolUseId } : {}),
    ...(typeof message.hidden === 'boolean' ? { hidden: message.hidden } : {}),
    ...(message.attachments
      ? {
          attachments: message.attachments.map(attachment => ({
            name: attachment.name,
            ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
            ...(typeof attachment.size === 'number' ? { size: attachment.size } : {}),
            ...(attachment.sessionAssetUri ? { sessionAssetUri: attachment.sessionAssetUri } : {}),
            ...(attachment.relativePath ? { relativePath: attachment.relativePath } : {}),
            ...(attachment.localUri ? { localUri: attachment.localUri } : {}),
          })),
        }
      : {}),
    ...(message.metadata ? { metadata: message.metadata } : {}),
    ...(message.messageType ? { messageType: message.messageType } : {}),
    ...(message.finalized !== undefined ? { finalized: message.finalized } : {}),
    ...(message.id ? { id: message.id } : {}),
    ...(Array.isArray(message.subtasks) && message.subtasks.length > 0
      ? { subtasks: message.subtasks }
      : {}),
  }));

  const toolExecutions = (conversation.toolExecutions ?? []).map(record => ({
    id: record.id,
    toolName: record.toolName,
    arguments: record.arguments ?? {},
    result: record.result ?? {},
    isError: record.isError === true,
    timestamp: toIsoString(record.timestamp) ?? new Date().toISOString(),
    filePath: record.filePath,
    ...(record.duration !== undefined ? { duration: record.duration } : {}),
    ...(record.displayName ? { displayName: record.displayName } : {}),
    ...(record.metadata ? { metadata: record.metadata } : {}),
    ...(record.fullToolData ? { fullToolData: record.fullToolData } : {}),
    ...(record.requiresApproval !== undefined ? { requiresApproval: record.requiresApproval } : {}),
    ...(record.approvalStatus ? { approvalStatus: record.approvalStatus } : {}),
    ...(record.provider ? { provider: record.provider } : {}),
    ...({}),
    ...(record.source ? { source: record.source } : {}),
  }));

  return {
    id: conversation.id,
    employeeId: conversation.employeeId,
    agentName: conversation.agentName,
    sessionPath: conversation.sessionPath,
    startTime: toIsoString(conversation.startTime) ?? new Date().toISOString(),
    lastActivity: toIsoString(conversation.lastActivity) ?? new Date().toISOString(),
    title: conversation.title,
    messages,
    toolExecutions,
    ...(conversation.pausedAction
      ? { pausedAction: normalizePausedAction(conversation.pausedAction) }
      : {}),
    ...(conversation.recordings ? { recordings: conversation.recordings } : {}),
    sessionContext: conversation.sessionContext ?? {},
    ...(conversation.metadata ? { metadata: conversation.metadata } : {}),
    ...(conversation.liveStreamSnapshots
      ? { liveStreamSnapshots: conversation.liveStreamSnapshots }
      : {}),
    ...(conversation.bugs ? { bugs: conversation.bugs } : {}),
  };
};

@singleton()
export class ChatHistoryTool extends BaseTool {
  constructor(
    @inject(ChatHistoryService) private readonly chatHistoryService: ChatHistoryService,
    @inject(ConversationSearchService)
    private readonly conversationSearchService: ConversationSearchService
  ) {
    super();
  }

  get id(): string {
    return 'chat_history';
  }

  get description(): string {
    return 'Manage chat history: list, get, search, rename, delete sessions, and fetch errors.';
  }

  get shortDescription(): string {
    return 'Chat history operations (list/search/delete/rename)';
  }

  get categories(): string[] {
    return ['System', 'Chat'];
  }

  async execute(args: ChatHistoryInput, _context?: ToolExecutionContext): Promise<CallToolResult> {
    const action = args.action;

    // Exhaustive switch ensures all actions are handled
    switch (action) {
      case 'list':
        if (args.history_source === 'codex') return this.listCodexSessions(args, _context);
        return this.listSessions(args);
      case 'get':
        return this.getSession(args, _context);
      case 'search':
        return this.searchSessions(args, _context);
      case 'rename':
        return this.renameSession(args);
      case 'add_participant':
        return this.addParticipant(args);
      case 'remove_participant':
        return this.removeParticipant(args);
      case 'delete':
        return this.deleteSession(args);
      case 'delete_all':
        return this.deleteAllSessions();
      case 'refresh':
        return this.refreshSessions(args);
      case 'errors':
        return this.getSessionErrors(args);
      default:
        // TypeScript will error here if any ChatHistoryAction is not handled
        return assertNever(action);
    }
  }

  private async listCodexSessions(args: ChatListInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    const employeeId = context?.employeeId?.trim();
    if (!employeeId || (args.employee_id && args.employee_id !== employeeId))
      return this.createErrorResult('The authorized employee is required for native Codex history.');
    const limit = Math.min(Math.max(Math.trunc(args.limit ?? 20), 1), 100);
    const offset = args.offset ?? 0;
    const page = await listNativeEmployeeConversations(container.resolve(FileStorageManager), employeeId, {
      limit, offset, allowPartial: true, signal: context?.abortSignal,
    });
    const runs = await container.resolve(DurableTaskRuntimeStore).list(500);
    const active = buildActiveSessionStateMap(getActiveProviderInvocations(), runs);
    for (const conversation of page.conversations) {
      const source = conversation.sessionContext?.nativeSourceSessionId;
      const sourceState = typeof source === 'string' ? active.get(source) : undefined;
      if (conversation.sessionContext?.nativeSelected && sourceState) active.set(conversation.id, sourceState);
    }
    const summaries = serializeRecentConversationSummaries(await withLatestTurnFailures(page.conversations), active);
    return this.createSuccessResult({
      action: 'list',
      success: true,
      summaries,
      totalCount: page.totalCount,
      totalCountExact: page.totalCountExact,
      hasMore: page.hasMore,
      ...(page.hasMore ? { nextOffset: offset + page.conversations.length } : {}),
      ...(page.partial ? { partial: true } : {}),
      lastScanTime: page.lastScanTime.toISOString(),
    }, 'system', `Loaded ${summaries.length} Codex chat summaries.`);
  }

  private lastIoSample = -Infinity;
  private async listSessions(args: ChatListInput): Promise<CallToolResult> {
    // A tiny asynchronous operation on a local file exercises the same worker
    // queue as the history scan. Compare with a main-loop tick, off the request
    // path, to distinguish queue or disk delays from a stalled event loop.
    const startedAt = performance.now();
    if (process.platform === 'win32' && startedAt - this.lastIoSample >= 10_000) {
      this.lastIoSample = startedAt;
      void Promise.all([
        fsPromises.stat(process.execPath).then(() => Math.round(performance.now() - startedAt)),
        new Promise<number>(resolve => setImmediate(() => resolve(Math.round(performance.now() - startedAt)))),
      ]).then(([statMs, tickMs]) => {
        if (statMs >= 1000) console.warn('[ChatHistory] Slow local file check', { statMs, tickMs });
      }).catch(() => undefined);
    }
    const requestedLimit =
      typeof args.limit === 'number' && Number.isFinite(args.limit)
        ? Math.min(Math.max(Math.trunc(args.limit), 1), 250)
        : 10; // Reduced default limit for faster response
    const initialScanLimit = Math.min(Math.max(requestedLimit * 6, 40), 200);
    const maxScanLimit = Math.min(Math.max(requestedLimit * 200, 800), 2000);
    const employeeId = args.employee_id;
    const includeHidden = args.include_hidden === true;

    const hasRealUserMessage = (conversation: SessionConversation): boolean => {
      const sessionContext =
        conversation.sessionContext && typeof conversation.sessionContext === 'object'
          ? (conversation.sessionContext as Record<string, unknown>)
          : undefined;

      if (
        (conversation.messages ?? []).some(
          message => message.role === 'user' && message.hidden !== true
        )
      ) {
        return true;
      }

      const firstUserMessage =
        typeof sessionContext?.firstUserMessage === 'string'
          ? sessionContext.firstUserMessage.trim()
          : '';
      if (firstUserMessage.length > 0) {
        return true;
      }

      if (
        sessionContext?.hiddenUntilUserMessage === true ||
        sessionContext?.awaitingUserMessage === true
      ) {
        return false;
      }
      return false;
    };

    const isHiddenSession = (conversation: SessionConversation): boolean => {
      const sessionContext = conversation.sessionContext as Record<string, unknown> | undefined;
      if (sessionContext?.hidden === true) {
        return true;
      }
      const sessionPath =
        typeof conversation.sessionPath === 'string' ? conversation.sessionPath : '';
      if (!sessionPath) {
        return false;
      }
      const hiddenToken = `${path.sep}hidden${path.sep}`;
      return sessionPath.includes(hiddenToken) || sessionPath.endsWith(`${path.sep}hidden`);
    };

    // Filter function - remove truly empty sessions
    const shouldIncludeSession = (summary: any, allowEmpty: boolean): boolean => {
      if (allowEmpty) {
        return true;
      }
      const hasCounts =
        typeof summary.messageCount === 'number' || typeof summary.toolExecutionCount === 'number';
      const hasActivity =
        (summary.messageCount ?? 0) > 0 ||
        (summary.toolExecutionCount ?? 0) > 0 ||
        Boolean(summary.preview) ||
        summary.hasPendingApproval === true;
      return hasCounts
        ? hasActivity
        : Boolean(summary.preview) || summary.hasPendingApproval === true;
    };

    // The first metadata page and durable run snapshot are independent.
    // Keep one snapshot for all pages, including sparse histories.
    let activeSessionMap: ReturnType<typeof buildActiveSessionStateMap> | undefined;

    // Fetch sessions until we have enough non-empty ones
    const allSummaries: any[] = [];
    const sessionPathBySummaryId = new Map<string, string>();
    const seenIds = new Set<string>();
    let fetchedTotal = 0;
    let lastScanTime = new Date();
    const maxAttempts = 6;
    let attempts = 0;
    let queryLimit = initialScanLimit;

    while (allSummaries.length < requestedLimit && attempts < maxAttempts) {
      attempts++;
      const batchSize = Math.min(queryLimit, maxScanLimit);

      const query = {
        employeeId,
        limit: batchSize,
        sortBy: 'lastActivity',
        sortOrder: 'desc',
        includeHidden,
        // Only request full data on first attempt, use cached data for subsequent
        includeMessages: false,
        includeToolExecutions: false,
      } as const;
      const allowEmptySummaries =
        includeHidden ||
        !(query.includeMessages === false && query.includeToolExecutions === false);

      const started = performance.now();
      const [result, durableRuns] = await Promise.all([
        this.chatHistoryService.getRecentConversations(query),
        activeSessionMap ? undefined : container.resolve(DurableTaskRuntimeStore).list(500),
      ]);
      activeSessionMap ??= buildActiveSessionStateMap(getActiveProviderInvocations(), durableRuns ?? []);
      const pageMs = Math.round(performance.now() - started);
      if (pageMs >= 2000) console.warn('[ChatHistory] Slow summary page', { pageMs, batchSize, attempts });
      fetchedTotal = result.totalCount;
      lastScanTime = result.lastScanTime;

      // Normalize and filter out empty sessions
      for (const conversation of await withLatestTurnFailures(result.conversations)) {
        const id = (conversation as any).id;
        if (seenIds.has(id)) {
          continue;
        }
        seenIds.add(id);

        if (!includeHidden && isHiddenSession(conversation as SessionConversation)) {
          continue;
        }

        if (!hasRealUserMessage(conversation as SessionConversation)) {
          continue;
        }

        const summary = normalizeSummary(
          conversation as SessionConversation,
          activeSessionMap.get(id)
        );
        const sessionPath = (conversation as SessionConversation).sessionPath;
        if (typeof sessionPath === 'string' && sessionPath.length > 0) {
          sessionPathBySummaryId.set(id, sessionPath);
        }

        // Only include sessions that have messages or tool executions
        if (shouldIncludeSession(summary, allowEmptySummaries)) {
          allSummaries.push(summary);
          if (allSummaries.length >= requestedLimit) {
            break;
          }
        }
      }

      // Stop if we've fetched all available or have enough
      if (result.conversations.length < batchSize || allSummaries.length >= requestedLimit) {
        break;
      }

      if (allSummaries.length >= requestedLimit || seenIds.size >= fetchedTotal) {
        break;
      }

      // Expand scan depth when placeholder sessions dominate recent history.
      const minimumNextLimit = Math.max(Math.ceil(fetchedTotal / 2), batchSize * 2);
      const expandedLimit = Math.min(minimumNextLimit, maxScanLimit);
      if (expandedLimit <= batchSize) {
        break;
      }
      queryLimit = expandedLimit;
    }

    console.log(`[chat-history-tool] Loaded ${allSummaries.length} summaries`);

    const resolveSortTimestamp = (summary: Record<string, unknown>): number => {
      const candidate = summary.lastMessageActivity ?? summary.lastActivity;
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        return candidate;
      }
      if (typeof candidate === 'string') {
        const parsed = Date.parse(candidate);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
      if (candidate instanceof Date) {
        const parsed = candidate.getTime();
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
      return 0;
    };

    const sortedSummaries = [...allSummaries].sort(
      (a, b) =>
        resolveSortTimestamp(b as Record<string, unknown>) -
        resolveSortTimestamp(a as Record<string, unknown>)
    );

    const filteredSummaries = sortedSummaries.slice(0, requestedLimit);
    await Promise.all(
      filteredSummaries.map(async (summary: Record<string, unknown>) => {
        const sessionPath = sessionPathBySummaryId.get(String(summary.id ?? ''));
        if (!sessionPath) {
          return;
        }

        const previewFramePath = await resolveSummaryPreviewFramePath(sessionPath);
        if (!previewFramePath) {
          return;
        }

        const existingContext =
          summary.sessionContext && typeof summary.sessionContext === 'object'
            ? (summary.sessionContext as Record<string, unknown>)
            : {};
        summary.sessionContext = {
          ...existingContext,
          recentPreviewFramePath: previewFramePath,
        };
      })
    );
    const hasMore = filteredSummaries.length >= requestedLimit && seenIds.size < fetchedTotal;
    const estimatedTotal = fetchedTotal;

    return this.createSuccessResult(
      {
        success: true,
        action: 'list',
        summaries: filteredSummaries,
        totalCount: estimatedTotal,
        hasMore,
        lastScanTime: toIsoString(lastScanTime),
      },
      'system',
      `Loaded ${filteredSummaries.length} conversation summaries.`
    );
  }

  private async getSession(args: ChatGetInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    const sessionId = args.session_id;
    const employeeId = args.employee_id;
    const includeMessages =
      typeof args.include_messages === 'boolean' ? args.include_messages : true;
    const includeToolExecutions =
      typeof args.include_tool_executions === 'boolean' ? args.include_tool_executions : true;
    const includeFullToolData =
      typeof args.include_full_tool_data === 'boolean' ? args.include_full_tool_data : false;
    const parseNonNegativeInt = (value: unknown): number | undefined => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return undefined;
      }
      const normalized = Math.trunc(value);
      return normalized >= 0 ? normalized : undefined;
    };
    const requestedMessageLimit = parseNonNegativeInt(args.message_limit);
    const messageLimit = Math.min(requestedMessageLimit ?? 100, 500);
    const messageOffset = parseNonNegativeInt(args.message_offset) ?? 0;
    const requestedToolExecutionLimit = parseNonNegativeInt(args.tool_execution_limit);
    const toolExecutionLimit = Math.min(requestedToolExecutionLimit ?? 50, 200);
    const toolExecutionOffset = parseNonNegativeInt(args.tool_execution_offset) ?? 0;

    if (!sessionId || !employeeId) {
      return this.createErrorResult('session_id and employee_id are required for get.');
    }

    let conversation = await this.chatHistoryService.getConversationById(sessionId, employeeId, {
      includeMessages,
      includeToolExecutions,
      includeFullToolData,
      messageLimit,
      messageOffset,
      toolExecutionLimit,
      toolExecutionOffset,
    });
    if (context?.employeeId === employeeId) {
      const storage = container.resolve(FileStorageManager);
      const native = await resolveNativeSessionHistory(storage, sessionId, employeeId, { readOnly: !includeToolExecutions });
      if (native) conversation = await hydrateNativeConversation(storage, conversation ?? {
        id: sessionId, employeeId, messages: [], toolExecutions: [],
      }, native, { includeMessages, messageLimit, messageOffset, messageCursor: args.message_cursor });
    }
    if (!conversation) {
      return this.createErrorResult(`Session not found: ${sessionId}`);
    }

    [conversation] = await withLatestTurnFailures([conversation]);
    const normalized = normalizeConversation(conversation);
    const sessionContext = normalized.sessionContext as Record<string, unknown>;
    const source = sessionContext.nativeSourceSessionId;
    const runtime = container.resolve(DurableTaskRuntimeStore);
    const statusSessionIds = [...new Set([
      conversation.id,
      ...(sessionContext.nativeSelected === true && typeof source === 'string' ? [source] : []),
    ])];
    const [usage, runs] = await Promise.all([
      readModelUsage({ sessionId, employeeId }),
      Promise.all(statusSessionIds.map(async id => [
        await runtime.getActiveBySessionId(id),
        await runtime.getResumableBySessionId(id),
      ])).then(rows => rows.flat().filter((run): run is NonNullable<typeof run> => run !== null)),
    ]);
    const active = buildActiveSessionStateMap(getActiveProviderInvocations(), runs);
    const sourceState = typeof source === 'string' ? active.get(source) : undefined;
    const activeEntry = sessionContext.nativeSelected === true && sourceState
      ? sourceState
      : active.get(conversation.id);
    const { executionStatus, blockingReason, sessionContext: state } = serializeRecentConversationSummary(conversation, activeEntry);
    return this.createSuccessResult(
      {
        success: true,
        action: 'get',
        conversation: {
          ...normalized,
          executionStatus,
          hasPendingApproval: activeEntry?.hasPendingApproval ?? false,
          ...(blockingReason ? { blockingReason } : {}),
          sessionContext: { ...normalized.sessionContext, ...(usage ? { usage } : {}), executionStatus,
            ...(args.include_todos && !messageOffset && !args.message_cursor
              ? { checklist: await chatChecklist(container.resolve(SessionTodoService), conversation.employeeId, conversation.id) }
              : {}),
            ...(state?.providerTurnError ? { providerTurnError: state.providerTurnError } : {}) },
        },
      },
      'system',
      `Loaded conversation ${sessionId}.`
    );
  }

  private async searchSessions(args: ChatSearchInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) {
      return this.createErrorResult('query is required for search.');
    }
    const limit =
      typeof args.limit === 'number' && Number.isFinite(args.limit)
        ? Math.min(Math.max(Math.trunc(args.limit), 1), 100)
        : 20;

    const employeeId = context?.employeeId?.trim();
    if (!employeeId) return this.createErrorResult('The authorized employee is required for search.');
    const results = await this.conversationSearchService.searchForAgent(query, limit, employeeId);
    const normalized = results.map(result => ({
      sessionId: result.sessionId,
      employeeId: result.employeeId,
      agentName: result.agentName,
      ticketId: result.ticketId,
      title: result.title,
      snippet: result.snippet,
      lastActivity: toIsoString(result.lastActivity) ?? new Date().toISOString(),
      score: result.score,
    }));

    return this.createSuccessResult(
      { success: true, action: 'search', results: normalized, query, count: normalized.length },
      'system',
      `Found ${normalized.length} matching sessions.`
    );
  }

  private async renameSession(args: ChatRenameInput): Promise<CallToolResult> {
    const sessionId = args.session_id;
    const employeeId = args.employee_id;
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    const tags =
      readStringList(args.tags).length > 0
        ? readStringList(args.tags)
        : readStringList(args.categories);

    if (!sessionId || !employeeId) {
      return this.createErrorResult('session_id and employee_id are required for rename.');
    }
    if (!title) {
      return this.createErrorResult('title is required for rename.');
    }

    const updatedTitle = await this.chatHistoryService.updateSessionTitle(
      employeeId,
      sessionId,
      title
    );
    if (tags.length > 0) {
      const conversation = await this.chatHistoryService.getConversationById(sessionId, employeeId, {
        includeMessages: false,
        includeToolExecutions: false,
        includeFullToolData: false,
      });
      await persistSessionTags(conversation?.sessionPath, tags);
    }
    return this.createSuccessResult(
      { success: true, action: 'rename', title: updatedTitle, tags },
      'system',
      `Updated title for ${sessionId}.`
    );
  }

  private async addParticipant(args: ChatAddParticipantInput): Promise<CallToolResult> {
    const sessionId = args.session_id?.trim();
    const employeeId = args.employee_id?.trim();
    const email = args.email?.trim();
    if (!sessionId || !employeeId) {
      return this.createErrorResult('session_id and employee_id are required for add_participant.');
    }
    if (!email) {
      return this.createErrorResult('email is required for add_participant.');
    }
    const team = desktopTeamExtension();
    if (!team) return this.createErrorResult(TEAM_UNAVAILABLE_MESSAGE);
    try {
      const participantEmails = await team.changeChatParticipant(this.chatHistoryService,
        { action: 'add', employeeId, sessionId, email });
      return this.createSuccessResult(
        {
          success: true,
          action: 'add_participant',
          email: email.toLowerCase(),
          participant_emails: participantEmails,
        },
        'system',
        `Added ${email} to ${sessionId}.`
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to add chat participant.'
      );
    }
  }

  private async removeParticipant(args: ChatRemoveParticipantInput): Promise<CallToolResult> {
    const sessionId = args.session_id?.trim();
    const employeeId = args.employee_id?.trim();
    const email = args.email?.trim();
    if (!sessionId || !employeeId) {
      return this.createErrorResult('session_id and employee_id are required for remove_participant.');
    }
    if (!email) {
      return this.createErrorResult('email is required for remove_participant.');
    }
    const team = desktopTeamExtension();
    if (!team) return this.createErrorResult(TEAM_UNAVAILABLE_MESSAGE);
    try {
      const participantEmails = await team.changeChatParticipant(this.chatHistoryService,
        { action: 'remove', employeeId, sessionId, email });
      return this.createSuccessResult(
        {
          success: true,
          action: 'remove_participant',
          email: email.toLowerCase(),
          participant_emails: participantEmails,
        },
        'system',
        `Removed ${email} from ${sessionId}.`
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to remove chat participant.'
      );
    }
  }

  private async deleteSession(args: ChatDeleteInput): Promise<CallToolResult> {
    const sessionId = args.session_id;
    const employeeId = args.employee_id;

    if (!sessionId || !employeeId) {
      return this.createErrorResult('session_id and employee_id are required for delete.');
    }

    const { deleted } = await this.chatHistoryService.deleteSession(employeeId, sessionId);
    if (!deleted) {
      return this.createErrorResult(`Session not found: ${sessionId}`);
    }

    return this.createSuccessResult(
      { success: true, action: 'delete', deleted: true },
      'system',
      `Deleted session ${sessionId}.`
    );
  }

  private async deleteAllSessions(): Promise<CallToolResult> {
    const deletedCount = await this.chatHistoryService.deleteAllSessions();
    return this.createSuccessResult(
      {
        success: true,
        action: 'delete_all',
        deletedCount,
        message: `Deleted ${deletedCount} session(s)`,
      },
      'system',
      `Deleted ${deletedCount} session(s).`
    );
  }

  private async refreshSessions(args: ChatRefreshInput): Promise<CallToolResult> {
    const employeeId = args.employee_id;
    const sessionId = args.session_id;

    if (employeeId && sessionId) {
      await this.chatHistoryService.refreshSession(employeeId, sessionId);
      return this.createSuccessResult(
        {
          success: true,
          action: 'refresh',
          message: `Refreshed session: ${sessionId} for agent: ${employeeId}`,
        },
        'system',
        `Refreshed session ${sessionId}.`
      );
    }

    await this.chatHistoryService.refreshSession(employeeId ?? '', sessionId ?? '');
    return this.createSuccessResult(
      { success: true, action: 'refresh', message: 'Session history cache cleared' },
      'system',
      'Session history cache cleared.'
    );
  }

  private async getSessionErrors(args: ChatErrorsInput): Promise<CallToolResult> {
    const sessionId = args.session_id;
    const employeeId = args.employee_id;

    if (!sessionId || !employeeId) {
      return this.createErrorResult('session_id and employee_id are required for errors.');
    }

    const recent = await this.chatHistoryService.getRecentToolErrors(sessionId, employeeId);
    if (!recent) {
      return this.createErrorResult(`Session not found: ${sessionId}`);
    }

    const errors: ToolExecutionError[] = recent.errors.map(tool => ({
      toolName: tool.toolName,
      timestamp: toIsoString(tool.timestamp) ?? new Date().toISOString(),
      arguments: tool.arguments ?? {},
      result: tool.result ?? {},
      ...(tool.metadata ? { metadata: tool.metadata } : {}),
    }));

    return this.createSuccessResult(
      {
        success: true,
        action: 'errors',
        sessionId,
        employeeId,
        errorCount: errors.length,
        errors,
      },
      'system',
      `Loaded the ${errors.length} most recent errored tool executions.`
    );
  }
}
