import {
  CallToolResult,
  ConversationSummary,
  P1ChatInput,
  SessionConversation,
  SessionPausedAction,
} from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../../../../../config/app-scheme';

import { ConversationSearchService } from '../../../../chat/conversation-search-service';
import { ChatHistoryService } from '../../../../chat/chat-history-service';
import { getActiveProviderInvocations } from '../../../../chat/chat-orchestrator-service';
import { stripPastedTags } from '../../../../../utils/text-utils';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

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
    agentId: action.agentId,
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
  activeEntry?: { status: 'active' | 'stopped' | 'ended'; hasPendingApproval: boolean }
) => {
  const pausedAction = normalizePausedAction(conversation.pausedAction ?? undefined);
  const hasPendingApproval = activeEntry?.hasPendingApproval ?? false;

  let status: 'active' | 'paused' | 'completed' = 'completed';
  if (activeEntry?.status === 'active') {
    status = 'active';
  }

  const sanitizedTitle =
    stripPastedTags(conversation.title || '').trim() ||
    conversation.title ||
    `Session ${conversation.id.split('-').pop()}`;

  const visibleMessages = conversation.messages?.filter(message => message?.hidden !== true) ?? [];
  const visibleToolExecutions =
    conversation.toolExecutions?.filter(tool => tool?.hiddenFromConversation !== true) ?? [];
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
    agentId: conversation.agentId,
    agentName: conversation.agentName,
    title: sanitizedTitle,
    lastActivity: toIsoString(conversation.lastActivity) ?? new Date().toISOString(),
    ...(lastMessageActivity ? { lastMessageActivity } : {}),
    messageCount,
    toolExecutionCount,
    hasErrors,
    ...(hasPendingApproval ? { hasPendingApproval } : {}),
    ...(pausedAction ? { pausedAction } : {}),
    ...(preview ? { preview } : {}),
    status,
    ...(conversation.sessionContext ? { sessionContext: conversation.sessionContext } : {}),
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
const LIVE_STREAM_PREVIEW_TAIL_BYTES = 1024 * 1024;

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
    const [, encodedAgentId, encodedSessionId, encodedRest] = sessionAssetsMatch;
    const baseRoot = resolveSessionPathBaseRoot(sessionPath);
    if (!baseRoot) {
      return undefined;
    }
    const restSegments = encodedRest
      .split('/')
      .filter(Boolean)
      .map(segment => decodeUriComponentSafe(segment));
    return path.join(
      baseRoot,
      'agents',
      decodeUriComponentSafe(encodedAgentId),
      'sessions',
      decodeUriComponentSafe(encodedSessionId),
      ...restSegments
    );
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
    const [, encodedAgentId, encodedSessionId, encodedRest] = uriMatch;
    const baseRoot = resolveSessionPathBaseRoot(sessionPath);
    if (!baseRoot) {
      return undefined;
    }
    const restSegments = encodedRest
      .split('/')
      .filter(Boolean)
      .map(segment => decodeUriComponentSafe(segment));
    return path.join(
      baseRoot,
      'agents',
      decodeUriComponentSafe(encodedAgentId),
      'sessions',
      decodeUriComponentSafe(encodedSessionId),
      ...restSegments
    );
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

const resolvePreviewFramePathFromAppScreenshotManifest = async (
  sessionPath: string
): Promise<string | undefined> => {
  const appsDir = path.join(sessionPath, 'apps');
  const latestScreenshotManifestPath = path.join(appsDir, 'latest-screenshot.json');
  const latestScreenshotsManifestPath = path.join(appsDir, 'latest-screenshots.json');

  const readManifestScreenshotPath = async (manifestPath: string): Promise<string | undefined> => {
    try {
      const raw = await fsPromises.readFile(manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const screenshotPath = pickNonEmptyString(parsed?.screenshotPath);
      if (!screenshotPath) {
        return undefined;
      }
      return (await resolveValidatedPreviewFramePath(screenshotPath, sessionPath)) ?? undefined;
    } catch {
      return undefined;
    }
  };

  const directManifestCandidate = await readManifestScreenshotPath(latestScreenshotManifestPath);
  if (directManifestCandidate) {
    return directManifestCandidate;
  }

  try {
    const raw = await fsPromises.readFile(latestScreenshotsManifestPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const windows =
      parsed?.windows && typeof parsed.windows === 'object'
        ? (parsed.windows as Record<string, unknown>)
        : null;
    if (!windows) {
      return undefined;
    }

    let bestPath: string | undefined;
    let bestTs = Number.NEGATIVE_INFINITY;
    for (const value of Object.values(windows)) {
      if (!value || typeof value !== 'object') {
        continue;
      }
      const record = value as Record<string, unknown>;
      const screenshotPath = pickNonEmptyString(record.screenshotPath);
      if (!screenshotPath) {
        continue;
      }
      const normalizedPath = await resolveValidatedPreviewFramePath(screenshotPath, sessionPath);
      if (!normalizedPath) {
        continue;
      }
      const ts = (() => {
        const timestamp = record.timestamp;
        if (typeof timestamp === 'number' && Number.isFinite(timestamp)) {
          return timestamp;
        }
        if (typeof timestamp === 'string') {
          const parsedTs = Date.parse(timestamp);
          if (Number.isFinite(parsedTs)) {
            return parsedTs;
          }
        }
        return Number.NEGATIVE_INFINITY;
      })();
      if (ts >= bestTs) {
        bestTs = ts;
        bestPath = normalizedPath;
      }
    }
    return bestPath;
  } catch {
    return undefined;
  }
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

  let latestFramePath: string | undefined;
  let latestRespondFramePath: string | undefined;
  let respondToUserProofExecutionId: string | undefined;
  for (const fileName of jsonEntries.slice(0, TOOL_USE_PREVIEW_SCAN_LIMIT)) {
    const metadata = await parseToolUseFile(fileName);
    if (!metadata) {
      continue;
    }
    if (!latestFramePath && metadata.framePath) {
      latestFramePath = await resolveValidatedPreviewFramePath(metadata.framePath, sessionPath);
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

  if (latestRespondFramePath || latestFramePath) {
    return latestRespondFramePath ?? latestFramePath;
  }

  const liveStreamPreview = await resolvePreviewFramePathFromLiveStreamEvents(sessionPath);
  const validatedLiveStreamPreview = await resolveValidatedPreviewFramePath(
    liveStreamPreview,
    sessionPath
  );
  if (validatedLiveStreamPreview) {
    return validatedLiveStreamPreview;
  }

  return await resolvePreviewFramePathFromAppScreenshotManifest(sessionPath);
};

const resolvePreviewFramePathFromLiveStreamEvents = async (
  sessionPath: string
): Promise<string | undefined> => {
  const eventsPath = path.join(sessionPath, 'live-streams', 'events.jsonl');
  let stats: fs.Stats | null = null;
  try {
    stats = await fsPromises.stat(eventsPath);
  } catch {
    return undefined;
  }

  const size = stats.size;
  const readSize = Math.min(size, LIVE_STREAM_PREVIEW_TAIL_BYTES);
  const start = Math.max(0, size - readSize);
  let content = '';
  try {
    const handle = await fsPromises.open(eventsPath, 'r');
    const buffer = Buffer.alloc(readSize);
    await handle.read(buffer, 0, readSize, start);
    await handle.close();
    content = buffer.toString('utf8');
  } catch {
    return undefined;
  }

  const lines = content.split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const frames = Array.isArray((parsed as any).frames) ? (parsed as any).frames : [];
    if (!frames.length) continue;
    for (let j = frames.length - 1; j >= 0; j -= 1) {
      const frame = frames[j];
      if (!frame || typeof frame !== 'object') continue;
      const pathCandidate = (frame as any).path;
      if (typeof pathCandidate !== 'string' || !pathCandidate.trim()) continue;
      if (!isRenderablePreviewFramePath(pathCandidate)) continue;
      return pathCandidate.trim();
    }
  }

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
    ...(record.hiddenFromConversation !== undefined
      ? { hiddenFromConversation: record.hiddenFromConversation }
      : {}),
    ...(record.source ? { source: record.source } : {}),
  }));

  return {
    id: conversation.id,
    agentId: conversation.agentId,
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
    ...(conversation.followUpSuggestions
      ? { followUpSuggestions: conversation.followUpSuggestions }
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
        return this.listSessions(args);
      case 'get':
        return this.getSession(args);
      case 'search':
        return this.searchSessions(args);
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

  private async listSessions(args: ChatListInput): Promise<CallToolResult> {
    const requestedLimit =
      typeof args.limit === 'number' && Number.isFinite(args.limit)
        ? Math.min(Math.max(Math.trunc(args.limit), 1), 250)
        : 10; // Reduced default limit for faster response
    const initialScanLimit = Math.min(Math.max(requestedLimit * 6, 40), 200);
    const maxScanLimit = Math.min(Math.max(requestedLimit * 200, 800), 2000);
    const agentId = args.agent_id;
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

    const activeSessions = getActiveProviderInvocations();
    const activeSessionMap = new Map<
      string,
      { status: 'active' | 'stopped' | 'ended'; hasPendingApproval: boolean }
    >();
    for (const session of activeSessions) {
      if (session.sessionId) {
        activeSessionMap.set(session.sessionId, {
          status: session.status === 'starting' ? 'active' : (session.status ?? 'active'),
          hasPendingApproval: session.hasPendingApproval ?? false,
        });
      }
    }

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
        agentId,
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

      const result = await this.chatHistoryService.getRecentConversations(query);
      fetchedTotal = result.totalCount;
      lastScanTime = result.lastScanTime;

      // Normalize and filter out empty sessions
      for (const conversation of result.conversations) {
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

  private async getSession(args: ChatGetInput): Promise<CallToolResult> {
    const sessionId = args.session_id;
    const agentId = args.agent_id;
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

    if (!sessionId || !agentId) {
      return this.createErrorResult('session_id and agent_id are required for get.');
    }

    const conversation = await this.chatHistoryService.getConversationById(sessionId, agentId, {
      includeMessages,
      includeToolExecutions,
      includeFullToolData,
      messageLimit,
      messageOffset,
      toolExecutionLimit,
      toolExecutionOffset,
    });
    if (!conversation) {
      return this.createErrorResult(`Session not found: ${sessionId}`);
    }

    return this.createSuccessResult(
      { success: true, action: 'get', conversation: normalizeConversation(conversation) },
      'system',
      `Loaded conversation ${sessionId}.`
    );
  }

  private async searchSessions(args: ChatSearchInput): Promise<CallToolResult> {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) {
      return this.createErrorResult('query is required for search.');
    }
    const limit =
      typeof args.limit === 'number' && Number.isFinite(args.limit)
        ? Math.min(Math.max(Math.trunc(args.limit), 1), 100)
        : 20;

    // Search must see newly appended durable timeline entries, not merely whatever happened to
    // be present during the first index pass after startup. This scan is incremental and joins
    // any pass already in flight.
    await this.conversationSearchService.indexAllConversations();

    const results = await this.conversationSearchService.search(query, limit);
    const normalized = results.map(result => ({
      sessionId: result.sessionId,
      agentId: result.agentId,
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
    const agentId = args.agent_id;
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    const tags =
      readStringList(args.tags).length > 0
        ? readStringList(args.tags)
        : readStringList(args.categories);

    if (!sessionId || !agentId) {
      return this.createErrorResult('session_id and agent_id are required for rename.');
    }
    if (!title) {
      return this.createErrorResult('title is required for rename.');
    }

    const updatedTitle = await this.chatHistoryService.updateSessionTitle(
      agentId,
      sessionId,
      title
    );
    if (tags.length > 0) {
      const conversation = await this.chatHistoryService.getConversationById(sessionId, agentId, {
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
    const agentId = args.agent_id?.trim();
    const email = args.email?.trim();
    if (!sessionId || !agentId) {
      return this.createErrorResult('session_id and agent_id are required for add_participant.');
    }
    if (!email) {
      return this.createErrorResult('email is required for add_participant.');
    }
    try {
      const participantEmails = await this.chatHistoryService.addSessionParticipantEmail(
        agentId,
        sessionId,
        email
      );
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
    const agentId = args.agent_id?.trim();
    const email = args.email?.trim();
    if (!sessionId || !agentId) {
      return this.createErrorResult('session_id and agent_id are required for remove_participant.');
    }
    if (!email) {
      return this.createErrorResult('email is required for remove_participant.');
    }
    try {
      const participantEmails = await this.chatHistoryService.removeSessionParticipantEmail(
        agentId,
        sessionId,
        email
      );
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
    const agentId = args.agent_id;

    if (!sessionId || !agentId) {
      return this.createErrorResult('session_id and agent_id are required for delete.');
    }

    const { deleted } = await this.chatHistoryService.deleteSession(agentId, sessionId);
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
    const agentId = args.agent_id;
    const sessionId = args.session_id;

    if (agentId && sessionId) {
      await this.chatHistoryService.refreshSession(agentId, sessionId);
      return this.createSuccessResult(
        {
          success: true,
          action: 'refresh',
          message: `Refreshed session: ${sessionId} for agent: ${agentId}`,
        },
        'system',
        `Refreshed session ${sessionId}.`
      );
    }

    await this.chatHistoryService.refreshSession(agentId ?? '', sessionId ?? '');
    return this.createSuccessResult(
      { success: true, action: 'refresh', message: 'Session history cache cleared' },
      'system',
      'Session history cache cleared.'
    );
  }

  private async getSessionErrors(args: ChatErrorsInput): Promise<CallToolResult> {
    const sessionId = args.session_id;
    const agentId = args.agent_id;

    if (!sessionId || !agentId) {
      return this.createErrorResult('session_id and agent_id are required for errors.');
    }

    const conversation = await this.chatHistoryService.getConversationById(sessionId, agentId);
    if (!conversation) {
      return this.createErrorResult(`Session not found: ${sessionId}`);
    }

    const erroredTools = (conversation.toolExecutions ?? []).filter(tool => tool.isError);
    const errors: ToolExecutionError[] = erroredTools.map(tool => ({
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
        agentId,
        errorCount: errors.length,
        errors,
      },
      'system',
      `Loaded ${errors.length} errored tool executions.`
    );
  }
}
