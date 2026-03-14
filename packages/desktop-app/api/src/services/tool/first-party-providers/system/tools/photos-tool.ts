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
const WINDOWS_PHOTOS_APP_ID = 'Microsoft.Windows.Photos';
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

export class PhotosTool extends BaseTool {
  get id(): string {
    return 'p1_photos';
  }

  get name(): string {
    return 'p1_photos';
  }

  get displayName(): string {
    return getToolSchema('p1_photos')?.displayName ?? 'Photos';
  }

  get description(): string {
    return getToolSchema('p1_photos')?.description ?? 'Browse and manage the native Photos app.';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (process.platform === 'darwin') {
      const { AppleProvider } = await import('../../app/apple/apple-provider');
      const provider = container.resolve(AppleProvider);
      const result = await provider.callTool('office_app_photos', args, context);
      return this.maybePublishPhotoFileStreams({
        action: String(args?.action ?? ''),
        args,
        result,
        context,
      });
    }

    if (process.platform === 'win32') {
      const { WindowsProvider } = await import('../../app/windows/windows-provider');
      const provider = container.resolve(WindowsProvider);
      if (!provider.hasTool('office_app_photos')) {
        return this.createErrorResult('Photos tools are not available on Windows.');
      }
      const result = await provider.callTool('office_app_photos', args, context);
      return this.maybePublishPhotoFileStreams({
        action: String(args?.action ?? ''),
        args,
        result,
        context,
      });
    }

    return this.createErrorResult('Photos tools are only available on macOS or Windows.');
  }

  private async maybePublishPhotoFileStreams(params: {
    action: string;
    args: Record<string, any>;
    result: CallToolResult;
    context?: ToolExecutionContext;
  }): Promise<CallToolResult> {
    const { action, args, result, context } = params;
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
      this.resolvePhotoAnnotationReason(action, args, result)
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
        console.warn('[PhotosTool] Failed to publish photo file stream:', {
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
    args: Record<string, any>,
    result: CallToolResult
  ): string {
    const resultMeta =
      result._meta && typeof result._meta === 'object'
        ? (result._meta as Record<string, unknown>)
        : undefined;
    const explicitReason =
      this.pickNonEmptyString(resultMeta?.toolReason) ??
      this.pickNonEmptyString(resultMeta?.reason) ??
      this.pickNonEmptyString(args?.x_aglit_ai_tool_reason) ??
      this.pickNonEmptyString(args?.reason);
    if (explicitReason) {
      return explicitReason;
    }

    switch (action) {
      case 'get_recent_photos': {
        const limit = this.parsePositiveInteger(args?.limit);
        return limit ? `View recent photos (last ${limit})` : 'View recent photos';
      }
      case 'get_random_photos':
      case 'get_random_photos_thumbnails':
        return 'View random photos';
      case 'search':
      case 'search_photos': {
        const query = this.pickNonEmptyString(args?.query);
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

    const nativeAppId = process.platform === 'win32' ? WINDOWS_PHOTOS_APP_ID : MACOS_PHOTOS_APP_ID;
    try {
      const icon = await getAppIconBase64(nativeAppId);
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
