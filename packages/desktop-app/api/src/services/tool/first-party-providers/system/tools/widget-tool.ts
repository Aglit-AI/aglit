import { promises as fs } from 'fs';
import path from 'path';

import {
  AglitWidgetDataDocument,
  AglitWidgetMediaItem,
  AglitWidgetStatus,
  CallToolResult,
} from '@aglit-ai/types';
import { container } from 'tsyringe';

import type { FileStorageManager } from '../../../../core/file-storage-manager';
import {
  ManagedWidgetResource,
  getManagedResourcesSnapshot,
} from '../../../../package/managed-aglit-pointer-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

type WidgetAction = 'list' | 'get' | 'create' | 'update' | 'delete';

const MAX_WIDGET_DATA_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_ITEMS = 50;
const HTTP_URL_PATTERN = /^https?:\/\//i;
const ALLOWED_MEDIA_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.svg',
  '.mp4',
  '.webm',
  '.mov',
  '.mp3',
  '.wav',
  '.ogg',
  '.pdf',
  '.json',
  '.csv',
  '.txt',
]);

const hasOwn = (value: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const isHttpUrl = (value: string): boolean => HTTP_URL_PATTERN.test(value);

const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const isPathWithinRoot = (candidatePath: string, rootPath: string): boolean => {
  const normalizedRoot = path.resolve(rootPath);
  const normalizedCandidate = path.resolve(candidatePath);
  return (
    normalizedCandidate === normalizedRoot ||
    normalizedCandidate.startsWith(`${normalizedRoot}${path.sep}`)
  );
};

const normalizeStatus = (value: unknown): AglitWidgetStatus | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (
    normalized === 'ok' ||
    normalized === 'stale' ||
    normalized === 'error' ||
    normalized === 'loading'
  ) {
    return normalized;
  }
  return null;
};

const normalizeUpdatedAt = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    return null;
  }
  return new Date(parsed).toISOString();
};

const parsePayloadRecord = (payload: unknown): Record<string, unknown> | null => {
  if (payload == null) {
    return null;
  }
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) {
      return null;
    }
    try {
      const parsed = JSON.parse(trimmed);
      return toRecord(parsed);
    } catch {
      return null;
    }
  }
  return toRecord(payload);
};

const normalizePayloadValue = (payload: unknown): Record<string, unknown> | undefined => {
  if (payload == null) {
    return undefined;
  }
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) {
      return undefined;
    }
    try {
      return toRecord(JSON.parse(trimmed)) ?? undefined;
    } catch {
      return undefined;
    }
  }
  return toRecord(payload) ?? undefined;
};

const payloadHasSeriesPoints = (payload: unknown): boolean => {
  const payloadRecord = parsePayloadRecord(payload);
  if (!payloadRecord) {
    return false;
  }

  const series = Array.isArray(payloadRecord.series) ? payloadRecord.series : [];
  for (const seriesEntry of series) {
    const seriesRecord = toRecord(seriesEntry);
    if (!seriesRecord) {
      continue;
    }
    const points = Array.isArray(seriesRecord.points) ? seriesRecord.points : [];
    if (points.length > 0) {
      return true;
    }
  }

  const bars = Array.isArray(payloadRecord.bars) ? payloadRecord.bars : [];
  if (bars.length > 0) {
    return true;
  }

  const rows = Array.isArray(payloadRecord.rows) ? payloadRecord.rows : [];
  return rows.length > 0;
};

type FailurePayloadInfo = {
  looksLikeFailure: boolean;
  message?: string;
};

const inspectFailurePayload = (payload: unknown): FailurePayloadInfo => {
  const payloadRecord = parsePayloadRecord(payload);
  if (!payloadRecord) {
    return { looksLikeFailure: false };
  }

  if (payloadHasSeriesPoints(payload)) {
    return { looksLikeFailure: false };
  }

  const reason =
    typeof payloadRecord.reason === 'string' && payloadRecord.reason.trim().length > 0
      ? payloadRecord.reason.trim()
      : '';
  const details =
    typeof payloadRecord.details === 'string' && payloadRecord.details.trim().length > 0
      ? payloadRecord.details.trim()
      : '';
  const payloadError =
    typeof payloadRecord.error === 'string' && payloadRecord.error.trim().length > 0
      ? payloadRecord.error.trim()
      : '';

  const combined = [reason, details, payloadError].filter(Boolean).join(' | ');
  if (!combined) {
    return { looksLikeFailure: false };
  }

  const lowered = combined.toLowerCase();
  const looksLikeFailure =
    lowered.includes('no data') ||
    lowered.includes('unavailable') ||
    lowered.includes('failed') ||
    lowered.includes('login') ||
    lowered.includes('auth');

  return {
    looksLikeFailure,
    message: combined,
  };
};

const resolveRuntimeWidgetJsonPath = (
  storageManager: FileStorageManager,
  dataFilePath: string
): string | null => {
  const trimmed = dataFilePath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return null;
  }
  if (!trimmed.toLowerCase().startsWith('runtime://')) {
    return null;
  }

  const relativePath = trimmed.slice('runtime://'.length).replace(/^\/+/, '');
  if (!relativePath || !relativePath.toLowerCase().startsWith('widgets/')) {
    return null;
  }

  const candidate = path.resolve(storageManager.userDataPath, relativePath);
  const allowedRoot = path.resolve(storageManager.userDataPath, 'widgets');
  if (!isPathWithinRoot(candidate, allowedRoot)) {
    return null;
  }
  if (path.extname(candidate).toLowerCase() !== '.json') {
    return null;
  }
  return candidate;
};

const resolveRuntimeWidgetMediaPath = (
  storageManager: FileStorageManager,
  mediaPath: string
): string | null => {
  const trimmed = mediaPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return null;
  }
  if (!trimmed.toLowerCase().startsWith('runtime://')) {
    return null;
  }
  const relativePath = trimmed.slice('runtime://'.length).replace(/^\/+/, '');
  if (!relativePath || !relativePath.toLowerCase().startsWith('widgets/')) {
    return null;
  }

  const candidate = path.resolve(storageManager.userDataPath, relativePath);
  const allowedRoot = path.resolve(storageManager.userDataPath, 'widgets');
  if (!isPathWithinRoot(candidate, allowedRoot)) {
    return null;
  }

  const extension = path.extname(candidate).toLowerCase();
  if (!extension || !ALLOWED_MEDIA_EXTENSIONS.has(extension)) {
    return null;
  }
  return candidate;
};

const sanitizeMediaItems = (
  media: unknown,
  storageManager: FileStorageManager
): AglitWidgetMediaItem[] => {
  if (!Array.isArray(media)) {
    throw new Error('media must be an array.');
  }
  if (media.length > MAX_MEDIA_ITEMS) {
    throw new Error(`media supports at most ${MAX_MEDIA_ITEMS} items.`);
  }

  const sanitized: AglitWidgetMediaItem[] = [];
  for (let index = 0; index < media.length; index += 1) {
    const mediaRecord = toRecord(media[index]);
    if (!mediaRecord) {
      continue;
    }

    const url =
      typeof mediaRecord.url === 'string' && mediaRecord.url.trim().length > 0
        ? mediaRecord.url.trim()
        : undefined;
    const runtimePath =
      typeof mediaRecord.path === 'string' && mediaRecord.path.trim().length > 0
        ? mediaRecord.path.trim()
        : undefined;

    if (!url && !runtimePath) {
      continue;
    }
    if (url && !isHttpUrl(url)) {
      throw new Error(`media[${index}] url must be http(s).`);
    }
    if (runtimePath && !resolveRuntimeWidgetMediaPath(storageManager, runtimePath)) {
      throw new Error(
        `media[${index}] path must be a safe runtime://widgets path with an allowed extension.`
      );
    }

    const rawType =
      typeof mediaRecord.type === 'string' ? mediaRecord.type.trim().toLowerCase() : '';
    const type =
      rawType === 'image' ||
      rawType === 'video' ||
      rawType === 'audio' ||
      rawType === 'file' ||
      rawType === 'url'
        ? rawType
        : undefined;

    const thumbnailUrl =
      typeof mediaRecord.thumbnailUrl === 'string' && mediaRecord.thumbnailUrl.trim().length > 0
        ? mediaRecord.thumbnailUrl.trim()
        : undefined;
    if (thumbnailUrl && !isHttpUrl(thumbnailUrl)) {
      throw new Error(`media[${index}] thumbnailUrl must be http(s).`);
    }

    sanitized.push({
      ...(typeof mediaRecord.id === 'string' && mediaRecord.id.trim().length > 0
        ? { id: mediaRecord.id.trim() }
        : { id: `media-${index + 1}` }),
      ...(typeof mediaRecord.label === 'string' && mediaRecord.label.trim().length > 0
        ? { label: mediaRecord.label.trim() }
        : {}),
      ...(type ? { type } : {}),
      ...(url ? { url } : {}),
      ...(runtimePath ? { path: runtimePath } : {}),
      ...(typeof mediaRecord.mimeType === 'string' && mediaRecord.mimeType.trim().length > 0
        ? { mimeType: mediaRecord.mimeType.trim() }
        : {}),
      ...(typeof mediaRecord.description === 'string' && mediaRecord.description.trim().length > 0
        ? { description: mediaRecord.description.trim() }
        : {}),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
    });
  }

  return sanitized;
};

type ReadWidgetDocumentResult = {
  data: AglitWidgetDataDocument | null;
  error?: string;
};

const readWidgetDataDocument = async (
  absoluteJsonPath: string,
  fallbackWidgetId: string
): Promise<ReadWidgetDocumentResult> => {
  let stat;
  try {
    stat = await fs.stat(absoluteJsonPath);
  } catch {
    return { data: null, error: 'Widget data file not found.' };
  }
  if (!stat.isFile()) {
    return { data: null, error: 'Widget data path is not a file.' };
  }
  if (stat.size <= 0 || stat.size > MAX_WIDGET_DATA_BYTES) {
    return { data: null, error: 'Widget data file size is invalid.' };
  }

  try {
    const raw = await fs.readFile(absoluteJsonPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const status = normalizeStatus(parsed.status) ?? 'ok';
    const updatedAt =
      normalizeUpdatedAt(parsed.updatedAt) ?? new Date(stat.mtimeMs || Date.now()).toISOString();
    const schemaVersion =
      typeof parsed.schemaVersion === 'string' && parsed.schemaVersion.trim().length > 0
        ? parsed.schemaVersion.trim()
        : '1';
    const widgetId =
      typeof parsed.widgetId === 'string' && parsed.widgetId.trim().length > 0
        ? parsed.widgetId.trim()
        : fallbackWidgetId;
    const sessionId =
      typeof parsed.sessionId === 'string' && parsed.sessionId.trim().length > 0
        ? parsed.sessionId.trim()
        : undefined;
    const media = Array.isArray(parsed.media)
      ? (parsed.media as Array<Record<string, unknown>>)
          .map(item => {
            const mediaRecord = toRecord(item);
            if (!mediaRecord) {
              return null;
            }
            const candidate: AglitWidgetMediaItem = {};
            if (typeof mediaRecord.id === 'string' && mediaRecord.id.trim().length > 0) {
              candidate.id = mediaRecord.id.trim();
            }
            if (typeof mediaRecord.label === 'string' && mediaRecord.label.trim().length > 0) {
              candidate.label = mediaRecord.label.trim();
            }
            if (typeof mediaRecord.type === 'string' && mediaRecord.type.trim().length > 0) {
              candidate.type = mediaRecord.type
                .trim()
                .toLowerCase() as AglitWidgetMediaItem['type'];
            }
            if (typeof mediaRecord.url === 'string' && mediaRecord.url.trim().length > 0) {
              candidate.url = mediaRecord.url.trim();
            }
            if (typeof mediaRecord.path === 'string' && mediaRecord.path.trim().length > 0) {
              candidate.path = mediaRecord.path.trim();
            }
            if (
              typeof mediaRecord.mimeType === 'string' &&
              mediaRecord.mimeType.trim().length > 0
            ) {
              candidate.mimeType = mediaRecord.mimeType.trim();
            }
            if (
              typeof mediaRecord.description === 'string' &&
              mediaRecord.description.trim().length > 0
            ) {
              candidate.description = mediaRecord.description.trim();
            }
            if (
              typeof mediaRecord.thumbnailUrl === 'string' &&
              mediaRecord.thumbnailUrl.trim().length > 0
            ) {
              candidate.thumbnailUrl = mediaRecord.thumbnailUrl.trim();
            }
            return candidate;
          })
          .filter((entry): entry is AglitWidgetMediaItem => entry !== null)
      : undefined;

    const normalizedPayload = hasOwn(parsed, 'payload') ? normalizePayloadValue(parsed.payload) : undefined;

    return {
      data: {
        schemaVersion,
        widgetId,
        ...(sessionId ? { sessionId } : {}),
        updatedAt,
        status,
        ...(normalizedPayload ? { payload: normalizedPayload } : {}),
        ...(typeof parsed.error === 'string' && parsed.error.trim().length > 0
          ? { error: parsed.error.trim() }
          : {}),
        ...(media ? { media } : {}),
      },
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : 'Failed to parse widget data JSON.',
    };
  }
};

export class WidgetTool extends BaseTool {
  get id(): string {
    return 'p1_widget';
  }

  get displayName(): string {
    return 'Widget';
  }

  get shortDescription(): string {
    return 'Manage runtime widget data';
  }

  get categories(): string[] {
    return ['Builder'];
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = (
      typeof args.action === 'string' ? args.action.trim().toLowerCase() : ''
    ) as WidgetAction;
    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: list, get, create, update, delete.'
      );
    }

    try {
      switch (action) {
        case 'list':
          return await this.listWidgets();
        case 'get':
          return await this.getWidget(args);
        case 'create':
          return await this.createWidget(args, context);
        case 'update':
          return await this.updateWidget(args, context);
        case 'delete':
          return await this.deleteWidget(args);
        default:
          return this.createErrorResult(
            `Unsupported action "${action}". Valid actions: list, get, create, update, delete.`
          );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to execute ${action}: ${message}`);
    }
  }

  private getStorageManager(): FileStorageManager {
    try {
      return container.resolve<FileStorageManager>('StorageManager');
    } catch {
      return container.resolve<FileStorageManager>('FileStorageManager');
    }
  }

  private async getManagedWidget(
    storageManager: FileStorageManager,
    widgetIdRaw: unknown
  ): Promise<ManagedWidgetResource | null> {
    const widgetId = typeof widgetIdRaw === 'string' ? widgetIdRaw.trim() : '';
    if (!widgetId) {
      return null;
    }
    const snapshot = await getManagedResourcesSnapshot(storageManager, { bustCache: true });
    const byManagedId = snapshot.widgets.find(widget => widget.id === widgetId);
    if (byManagedId) {
      return byManagedId;
    }

    const byOriginalId = snapshot.widgets.filter(widget => widget.originalId === widgetId);
    if (byOriginalId.length === 1) {
      return byOriginalId[0];
    }
    if (byOriginalId.length > 1) {
      throw new Error(
        `Multiple managed widgets matched originalId "${widgetId}". Use the exact managed widget id from p1_widget list.`
      );
    }

    const byPrefixedSuffix = snapshot.widgets.filter(widget => widget.id.endsWith(`_${widgetId}`));
    if (byPrefixedSuffix.length === 1) {
      return byPrefixedSuffix[0];
    }
    if (byPrefixedSuffix.length > 1) {
      throw new Error(
        `Multiple managed widgets matched suffix "${widgetId}". Use the exact managed widget id from p1_widget list.`
      );
    }

    return null;
  }

  private async listWidgets(): Promise<CallToolResult> {
    const storageManager = this.getStorageManager();
    const snapshot = await getManagedResourcesSnapshot(storageManager, { bustCache: true });
    const widgets = await Promise.all(
      snapshot.widgets.map(async widgetEntry => {
        const dataFilePath =
          typeof widgetEntry.widget.dataFilePath === 'string'
            ? widgetEntry.widget.dataFilePath.trim()
            : '';
        const absolutePath = dataFilePath
          ? resolveRuntimeWidgetJsonPath(storageManager, dataFilePath)
          : null;
        let hasData = false;
        if (absolutePath) {
          try {
            const stat = await fs.stat(absolutePath);
            hasData = stat.isFile() && stat.size > 0;
          } catch {
            hasData = false;
          }
        }

        return {
          id: widgetEntry.id,
          originalId: widgetEntry.originalId,
          name: widgetEntry.widget.name,
          primitive: widgetEntry.widget.primitive,
          dataFilePath,
          hasData,
          readOnly: true,
          managedSource: widgetEntry.source,
        };
      })
    );

    const widgetLines = widgets.map(
      widget =>
        `- id: ${widget.id} | originalId: ${widget.originalId} | primitive: ${widget.primitive} | hasData: ${widget.hasData ? 'yes' : 'no'}`
    );
    const summaryText =
      widgets.length > 0
        ? `Managed widgets (${widgets.length}):\n${widgetLines.join('\n')}`
        : 'No managed widgets found.';

    return this.createSuccessResult(
      {
        success: true,
        action: 'list',
        widgets,
      },
      summaryText
    );
  }

  private async getWidget(args: Record<string, unknown>): Promise<CallToolResult> {
    const storageManager = this.getStorageManager();
    const widget = await this.getManagedWidget(storageManager, args.widgetId);
    if (!widget) {
      return this.createErrorResult('Managed widget not found for widgetId.');
    }
    const dataFilePath =
      typeof widget.widget.dataFilePath === 'string' ? widget.widget.dataFilePath.trim() : '';
    if (!dataFilePath) {
      return this.createErrorResult(`Widget ${widget.id} does not define a runtime data file.`);
    }
    const absoluteJsonPath = resolveRuntimeWidgetJsonPath(storageManager, dataFilePath);
    if (!absoluteJsonPath) {
      return this.createErrorResult(`Widget ${widget.id} has an invalid runtime data path.`);
    }

    const { data, error } = await readWidgetDataDocument(absoluteJsonPath, widget.id);
    if (!data) {
      return this.createErrorResult(error || `No data found for widget ${widget.id}.`);
    }

    return this.createSuccessResult({
      success: true,
      action: 'get',
      widget: {
        id: widget.id,
        originalId: widget.originalId,
        name: widget.widget.name,
        primitive: widget.widget.primitive,
        dataFilePath,
      },
      data,
    });
  }

  private async createWidget(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const storageManager = this.getStorageManager();
    const widget = await this.getManagedWidget(storageManager, args.widgetId);
    if (!widget) {
      return this.createErrorResult('Managed widget not found for widgetId.');
    }

    const dataFilePath =
      typeof widget.widget.dataFilePath === 'string' ? widget.widget.dataFilePath.trim() : '';
    const absoluteJsonPath = dataFilePath
      ? resolveRuntimeWidgetJsonPath(storageManager, dataFilePath)
      : null;
    if (!absoluteJsonPath) {
      return this.createErrorResult(`Widget ${widget.id} has an invalid runtime data path.`);
    }

    const overwrite = args.overwrite === true;
    const existing = await readWidgetDataDocument(absoluteJsonPath, widget.id);
    if (existing.data && !overwrite) {
      return this.createErrorResult(
        `Widget data already exists for ${widget.id}. Use overwrite=true or action=update.`
      );
    }

    const document = this.buildWidgetDataDocument(
      args,
      storageManager,
      widget.id,
      undefined,
      context
    );
    await this.writeWidgetDataDocument(absoluteJsonPath, document);

    return this.createSuccessResult({
      success: true,
      action: 'create',
      widgetId: widget.id,
      dataFilePath,
      data: document,
    });
  }

  private async updateWidget(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const storageManager = this.getStorageManager();
    const widget = await this.getManagedWidget(storageManager, args.widgetId);
    if (!widget) {
      return this.createErrorResult('Managed widget not found for widgetId.');
    }

    const dataFilePath =
      typeof widget.widget.dataFilePath === 'string' ? widget.widget.dataFilePath.trim() : '';
    const absoluteJsonPath = dataFilePath
      ? resolveRuntimeWidgetJsonPath(storageManager, dataFilePath)
      : null;
    if (!absoluteJsonPath) {
      return this.createErrorResult(`Widget ${widget.id} has an invalid runtime data path.`);
    }

    const existing = await readWidgetDataDocument(absoluteJsonPath, widget.id);
    if (!existing.data) {
      return this.createErrorResult(
        existing.error || `Widget data not found for ${widget.id}. Use action=create first.`
      );
    }

    const document = this.buildWidgetDataDocument(
      args,
      storageManager,
      widget.id,
      existing.data,
      context
    );
    await this.writeWidgetDataDocument(absoluteJsonPath, document);

    return this.createSuccessResult({
      success: true,
      action: 'update',
      widgetId: widget.id,
      dataFilePath,
      data: document,
    });
  }

  private async deleteWidget(args: Record<string, unknown>): Promise<CallToolResult> {
    const storageManager = this.getStorageManager();
    const widget = await this.getManagedWidget(storageManager, args.widgetId);
    if (!widget) {
      return this.createErrorResult('Managed widget not found for widgetId.');
    }

    const dataFilePath =
      typeof widget.widget.dataFilePath === 'string' ? widget.widget.dataFilePath.trim() : '';
    const absoluteJsonPath = dataFilePath
      ? resolveRuntimeWidgetJsonPath(storageManager, dataFilePath)
      : null;
    if (!absoluteJsonPath) {
      return this.createErrorResult(`Widget ${widget.id} has an invalid runtime data path.`);
    }

    let deleted = false;
    try {
      await fs.unlink(absoluteJsonPath);
      deleted = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw error;
      }
    }

    return this.createSuccessResult({
      success: true,
      action: 'delete',
      widgetId: widget.id,
      deleted,
    });
  }

  private buildWidgetDataDocument(
    args: Record<string, unknown>,
    storageManager: FileStorageManager,
    widgetId: string,
    existing?: AglitWidgetDataDocument,
    context?: ToolExecutionContext
  ): AglitWidgetDataDocument {
    const status = normalizeStatus(args.status) ?? existing?.status ?? 'ok';
    const schemaVersion =
      typeof args.schemaVersion === 'string' && args.schemaVersion.trim().length > 0
        ? args.schemaVersion.trim()
        : (existing?.schemaVersion ?? '1');
    const updatedAt = normalizeUpdatedAt(args.updatedAt) ?? new Date().toISOString();
    const sessionIdFromArgs =
      typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
        ? args.sessionId.trim()
        : undefined;
    const sessionIdFromContext =
      typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
        ? context.sessionId.trim()
        : undefined;
    const sessionId = sessionIdFromArgs ?? sessionIdFromContext ?? existing?.sessionId;
    const isRootAgent = (context?.agentId || '').trim() === 'root-agent';
    if (isRootAgent && !sessionId) {
      throw new Error('sessionId is required for root-agent widget writes.');
    }

    const hasPayloadArg = hasOwn(args, 'payload');
    let nextPayload: Record<string, unknown> | undefined = hasPayloadArg
      ? normalizePayloadValue(args.payload)
      : existing?.payload;

    const hasErrorArg = hasOwn(args, 'error');
    let nextError =
      hasErrorArg && typeof args.error === 'string' && args.error.trim().length > 0
        ? args.error.trim()
        : hasErrorArg
          ? undefined
          : existing?.error;

    const preserveExistingPayloadOnFailure = args.preserveExistingPayloadOnFailure !== false;
    const forceReplacePayloadOnFailure = args.forceReplacePayloadOnFailure === true;
    const statusIndicatesFailure = status === 'error' || status === 'stale';
    const existingHasUsablePayload = payloadHasSeriesPoints(existing?.payload);
    const incomingFailurePayload = inspectFailurePayload(nextPayload);

    // Keep the last usable payload when a write reports transient/no-data failure.
    // This avoids wiping charts/tables after temporary source outages.
    if (
      statusIndicatesFailure &&
      hasPayloadArg &&
      preserveExistingPayloadOnFailure &&
      !forceReplacePayloadOnFailure &&
      existingHasUsablePayload &&
      incomingFailurePayload.looksLikeFailure
    ) {
      nextPayload = existing?.payload;
      if (!nextError && incomingFailurePayload.message) {
        nextError = incomingFailurePayload.message;
      }
    }

    const hasMediaArg = hasOwn(args, 'media');
    let nextMedia = existing?.media;
    if (hasMediaArg) {
      if (args.media == null) {
        nextMedia = undefined;
      } else {
        nextMedia = sanitizeMediaItems(args.media, storageManager);
      }
    }

    const document: AglitWidgetDataDocument = {
      schemaVersion,
      widgetId,
      ...(sessionId ? { sessionId } : {}),
      updatedAt,
      status,
    };
    if (hasPayloadArg) {
      if (nextPayload !== undefined) {
        document.payload = nextPayload;
      }
    } else if (existing && existing.payload !== undefined) {
      document.payload = existing.payload;
    }
    if (nextError) {
      document.error = nextError;
    }
    if (hasMediaArg) {
      if (nextMedia) {
        document.media = nextMedia;
      }
    } else if (existing?.media) {
      document.media = existing.media;
    }

    return document;
  }

  private async writeWidgetDataDocument(
    absoluteJsonPath: string,
    document: AglitWidgetDataDocument
  ): Promise<void> {
    await fs.mkdir(path.dirname(absoluteJsonPath), { recursive: true });
    const serialized = JSON.stringify(document, null, 2);
    const size = Buffer.byteLength(serialized, 'utf8');
    if (size > MAX_WIDGET_DATA_BYTES) {
      throw new Error(
        `Widget data exceeds ${Math.round(MAX_WIDGET_DATA_BYTES / 1024 / 1024)} MB limit.`
      );
    }
    await fs.writeFile(absoluteJsonPath, serialized, 'utf8');
  }
}
