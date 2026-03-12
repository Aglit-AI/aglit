import {
  CallToolResult,
  type LiveStream,
  type VisualFrame,
  WELL_KNOWN_APP_IDS,
  getToolSchema,
} from '@aglit-ai/types';
import path from 'path';
import { container } from 'tsyringe';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { getAppIconBase64 } from '../../../../core/window/window-management-service';
import { PlotTool } from './plot-tool';
import { SlidesTool } from './slides-tool';
import { SpreadsheetsTool } from './spreadsheets-tool';
import { TranscribeAudioTool } from './transcribe-audio-tool';
import { ACTION_OS_EXTENSION } from '../../../../../utils/tool-schema-os-filter';

type OfficeTarget = 'slides' | 'spreadsheets' | 'plot' | 'app' | 'transcribe';
type AppTarget =
  | 'calendar'
  | 'reminders'
  | 'notes'
  | 'mail'
  | 'contacts'
  | 'photos'
  | 'call'
  | 'find_my_friends';

type PhotoCandidate = {
  filePath: string;
  framePath: string;
  name: string;
};

const PHOTO_ACTIONS_WITH_FILE_RESULTS = new Set<string>([
  'get_recent_photos',
  'get_random_photos',
  'get_random_photos_thumbnails',
  'search',
  'search_photos',
  'list',
]);
const MAX_PHOTO_STREAMS_PER_CALL = 6;
const MACOS_PHOTOS_APP_ID = 'com.apple.Photos';
const PHOTO_APP_ICON_FALLBACK = (() => {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
      <defs>
        <radialGradient id="center" cx="50%" cy="50%" r="55%">
          <stop offset="0%" stop-color="#f8fafc" />
          <stop offset="100%" stop-color="#fde68a" />
        </radialGradient>
      </defs>
      <rect width="48" height="48" rx="12" fill="#0f172a" />
      <g transform="translate(24 24)">
        <ellipse rx="6" ry="14" fill="#ec4899" />
        <ellipse rx="6" ry="14" transform="rotate(45)" fill="#f97316" />
        <ellipse rx="6" ry="14" transform="rotate(90)" fill="#eab308" />
        <ellipse rx="6" ry="14" transform="rotate(135)" fill="#22c55e" />
      </g>
      <circle cx="24" cy="24" r="6" fill="url(#center)" />
    </svg>
  `;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
})();

const normalizeOs = (value: string): string => value.toLowerCase();
const normalizeAction = (value: string): string => value.trim();
const extractAppActionOsMap = (): Record<string, string[]> | null => {
  const schema = getToolSchema('p1_office')?.inputSchema as any;
  const variants = Array.isArray(schema?.oneOf) ? schema.oneOf : [];
  for (const variant of variants) {
    if (variant?.properties?.tool?.const === 'app') {
      const actionSchema = variant?.properties?.action;
      const actionMap = actionSchema?.[ACTION_OS_EXTENSION];
      if (actionMap && typeof actionMap === 'object') {
        return actionMap as Record<string, string[]>;
      }
    }
  }
  return null;
};
const APP_ACTION_OS_MAP = extractAppActionOsMap();

const isActionSupportedForOs = (action: string, os: string): boolean => {
  if (!APP_ACTION_OS_MAP) {
    return true;
  }
  const normalizedAction = normalizeAction(action);
  const allowed = APP_ACTION_OS_MAP[normalizedAction];
  if (!Array.isArray(allowed)) {
    return true;
  }
  const normalizedOs = normalizeOs(os);
  return allowed.map(normalizeOs).includes(normalizedOs);
};

/**
 * Consolidated office tool for slides, spreadsheets, and plots.
 */
export class OfficeTool extends BaseTool {
  private readonly tools: Map<OfficeTarget, BaseTool>;

  constructor() {
    super();
    this.tools = new Map<OfficeTarget, BaseTool>([
      ['slides', new SlidesTool()],
      ['spreadsheets', new SpreadsheetsTool()],
      ['plot', new PlotTool()],
      ['transcribe', new TranscribeAudioTool()],
    ]);
  }

  get id(): string {
    return 'p1_office';
  }

  get name(): string {
    return 'p1_office';
  }

  get displayName(): string {
    return getToolSchema('p1_office')?.displayName ?? 'Office';
  }

  get description(): string {
    return getToolSchema('p1_office')?.description ?? 'Create slides, spreadsheets, and charts.';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { tool, action, args: nestedArgs, ...rest } = args ?? {};
    if (!tool) {
      return this.createErrorResult('tool is required');
    }
    if (!action) {
      return this.createErrorResult('action is required');
    }

    const target = String(tool) as OfficeTarget;
    if (target === 'app') {
      return this.executeAppAction(action, nestedArgs ?? {}, rest, context);
    }
    const delegate = this.tools.get(target);
    if (!delegate) {
      return this.createErrorResult(`Unsupported office tool: ${tool}`);
    }

    const forwardedArgs = { action, ...(nestedArgs ?? {}), ...rest };
    return delegate.execute(forwardedArgs, context);
  }

  private async executeAppAction(
    action: string,
    nestedArgs: Record<string, any>,
    rest: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const app = rest.app ?? nestedArgs.app;
    if (!app) {
      return this.createErrorResult('app is required for tool=app');
    }
    const normalizedAction = String(action);
    if (!isActionSupportedForOs(normalizedAction, process.platform)) {
      return this.createErrorResult(
        `Action "${normalizedAction}" is not supported on ${process.platform}.`
      );
    }

    const appTarget = String(app) as AppTarget;
    const toolIdMap: Record<AppTarget, string> = {
      calendar: 'office_app_calendar',
      reminders: 'office_app_reminders',
      notes: 'office_app_notes',
      mail: 'office_app_mail',
      contacts: 'office_app_contacts',
      photos: 'office_app_photos',
      call: 'office_app_call',
      find_my_friends: 'office_app_find_my_friends',
    };

    const toolId = toolIdMap[appTarget];
    if (!toolId) {
      return this.createErrorResult(`Unsupported app: ${app}`);
    }

    if (process.platform === 'darwin') {
      const { AppleProvider } = await import('../../app/apple/apple-provider');
      const provider = container.resolve(AppleProvider);
      const forwardedArgs = { action, ...nestedArgs, ...rest };
      const result = await provider.callTool(toolId, forwardedArgs, context);
      if (appTarget === 'photos') {
        return this.maybePublishPhotoFileStreams({
          action: normalizedAction,
          executionArgs: forwardedArgs,
          result,
          context,
        });
      }
      return result;
    }

    if (process.platform === 'win32') {
      const { WindowsProvider } = await import('../../app/windows/windows-provider');
      const provider = container.resolve(WindowsProvider);
      if (!provider.hasTool(toolId)) {
        return this.createErrorResult(`App tools (${app}) are not available on Windows.`);
      }
      const forwardedArgs = { action, ...nestedArgs, ...rest };
      const result = await provider.callTool(toolId, forwardedArgs, context);
      if (appTarget === 'photos') {
        return this.maybePublishPhotoFileStreams({
          action: normalizedAction,
          executionArgs: forwardedArgs,
          result,
          context,
        });
      }
      return result;
    }

    return this.createErrorResult(`App tools (${app}) are only available on macOS or Windows.`);
  }

  private async maybePublishPhotoFileStreams(params: {
    action: string;
    executionArgs: Record<string, any>;
    result: CallToolResult;
    context?: ToolExecutionContext;
  }): Promise<CallToolResult> {
    const { action, executionArgs, result, context } = params;
    if (result.isError) {
      return result;
    }
    if (!PHOTO_ACTIONS_WITH_FILE_RESULTS.has(action)) {
      return result;
    }
    if (!context?.agentId || !context.sessionId) {
      return result;
    }

    const candidates = this.extractPhotoCandidates(result).slice(0, MAX_PHOTO_STREAMS_PER_CALL);
    if (candidates.length === 0) {
      return result;
    }
    const annotationReason = this.withToolDisplayNamePrefix(
      this.resolvePhotoAnnotationReason(action, executionArgs, result)
    );
    const photoAppIcon = await this.resolvePhotoAppIcon(result);

    let controller: LiveStreamControllerService;
    try {
      controller = container.resolve(LiveStreamControllerService);
    } catch {
      return result;
    }

    const publishedStreamIds: string[] = [];

    for (const candidate of candidates) {
      const streamId = this.buildPhotoStreamId(candidate.filePath);
      const now = Date.now();
      const frame: VisualFrame = {
        type: 'visual',
        path: candidate.framePath,
        timestamp: now,
      };
      const snapshot: LiveStream = {
        streamId,
        sessionId: context.sessionId,
        agentId: context.agentId,
        appId: WELL_KNOWN_APP_IDS.FILE,
        appName: 'Photos',
        appIcon: photoAppIcon,
        windowId: candidate.filePath,
        windowName: candidate.name,
        timestamp: now,
        updatedAt: now,
        status: 'ended',
        frames: [frame],
        annotations: [
          {
            timestamp: now,
            toolReason: annotationReason,
            action,
            toolId: this.id,
            ...(context.id ? { executionId: context.id } : {}),
          },
        ],
      };

      try {
        await controller.publishEvent(context.agentId, context.sessionId, snapshot);
        await controller.persistStreamSnapshot({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId,
          streamType: 'file',
          snapshot,
        });
        publishedStreamIds.push(streamId);
      } catch (error) {
        console.warn('[OfficeTool] Failed to publish photo file stream:', {
          filePath: candidate.filePath,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (publishedStreamIds.length === 0) {
      return result;
    }

    const existingMeta =
      result._meta && typeof result._meta === 'object'
        ? (result._meta as Record<string, unknown>)
        : {};

    return {
      ...result,
      _meta: {
        ...existingMeta,
        streamId: publishedStreamIds[0],
        photoStreamIds: publishedStreamIds,
      },
    };
  }

  private resolvePhotoAnnotationReason(
    action: string,
    executionArgs: Record<string, any>,
    result: CallToolResult
  ): string {
    const resultMeta =
      result._meta && typeof result._meta === 'object'
        ? (result._meta as Record<string, unknown>)
        : undefined;
    const explicitReason =
      this.pickNonEmptyString(resultMeta?.toolReason) ??
      this.pickNonEmptyString(resultMeta?.reason) ??
      this.pickNonEmptyString(executionArgs?.x_aglit_ai_tool_reason) ??
      this.pickNonEmptyString(executionArgs?.reason);
    if (explicitReason) {
      return explicitReason;
    }

    switch (action) {
      case 'get_recent_photos': {
        const limit = this.parsePositiveInteger(executionArgs?.limit);
        return limit ? `Get recent photos (last ${limit})` : 'Get recent photos';
      }
      case 'get_random_photos': {
        const limit = this.parsePositiveInteger(executionArgs?.limit);
        return limit ? `Get random photos (count ${limit})` : 'Get random photos';
      }
      case 'get_random_photos_thumbnails': {
        const limit = this.parsePositiveInteger(executionArgs?.limit);
        return limit
          ? `Get random photo thumbnails (count ${limit})`
          : 'Get random photo thumbnails';
      }
      case 'search':
      case 'search_photos': {
        const query = this.pickNonEmptyString(executionArgs?.query);
        return query ? `Search photos for "${query}"` : 'Search photos';
      }
      case 'list':
        return 'List photos';
      default:
        return 'View photo';
    }
  }

  private withToolDisplayNamePrefix(reason: string): string {
    const trimmed = reason.trim();
    if (!trimmed) {
      return this.displayName;
    }
    const prefix = `${this.displayName}:`;
    if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
      return trimmed;
    }
    return `${prefix} ${trimmed}`;
  }

  private parsePositiveInteger(value: unknown): number | null {
    const raw =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? Number.parseInt(value, 10)
          : Number.NaN;
    if (!Number.isFinite(raw)) {
      return null;
    }
    const normalized = Math.trunc(raw);
    return normalized > 0 ? normalized : null;
  }

  private async resolvePhotoAppIcon(result: CallToolResult): Promise<string> {
    const resultMeta =
      result._meta && typeof result._meta === 'object'
        ? (result._meta as Record<string, unknown>)
        : undefined;
    const explicitIcon = this.pickNonEmptyString(resultMeta?.appIcon);
    if (explicitIcon) {
      return explicitIcon;
    }

    try {
      const icon = await getAppIconBase64(MACOS_PHOTOS_APP_ID);
      if (icon && icon.trim().length > 0) {
        return icon;
      }
    } catch {
      // Ignore icon lookup failures and fallback to built-in icon.
    }

    return PHOTO_APP_ICON_FALLBACK;
  }

  private extractPhotoCandidates(result: CallToolResult): PhotoCandidate[] {
    const meta =
      result._meta && typeof result._meta === 'object'
        ? (result._meta as Record<string, unknown>)
        : undefined;
    const payloads = [meta?.result, meta?.data];
    const seen = new Set<string>();
    const candidates: PhotoCandidate[] = [];

    for (const payload of payloads) {
      if (!payload || typeof payload !== 'object') {
        continue;
      }
      const photos = (payload as { photos?: unknown }).photos;
      if (!Array.isArray(photos)) {
        continue;
      }

      for (const photo of photos) {
        if (!photo || typeof photo !== 'object') {
          continue;
        }
        const record = photo as Record<string, unknown>;
        const filePath =
          this.pickNonEmptyString(record.filePath) ??
          this.pickNonEmptyString(record.path) ??
          this.pickNonEmptyString(record.photoPath);
        if (!filePath || seen.has(filePath)) {
          continue;
        }

        const assetUrl = this.pickNonEmptyString(record.assetUrl);
        const framePath = assetUrl && !assetUrl.startsWith('data:') ? assetUrl : filePath;
        const name =
          this.pickNonEmptyString(record.name) ??
          this.pickNonEmptyString(record.title) ??
          path.basename(filePath);

        seen.add(filePath);
        candidates.push({ filePath, framePath, name });
      }
    }

    return candidates;
  }

  private pickNonEmptyString(value: unknown): string | undefined {
    if (typeof value !== 'string') {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  private buildPhotoStreamId(filePath: string): string {
    const normalizedPath = filePath.replace(/\\/g, '/');
    const baseName = path.basename(normalizedPath).replace(/[^a-zA-Z0-9_-]+/g, '_') || 'photo';
    return `photo-${baseName}-${this.simpleHash(normalizedPath)}`;
  }

  private simpleHash(value: string): string {
    let hash = 0;
    for (let i = 0; i < value.length; i += 1) {
      hash = (hash << 5) - hash + value.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash).toString(36);
  }
}
