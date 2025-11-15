import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { container } from 'tsyringe';

import { LiveStreamStateService } from '../../../../live-stream/live-stream-state-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import type { ScreenVisionPayload } from '../../../../vision/screen-vision-service';
const FORMAT_MIME_TYPE: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

const DEFAULT_MIME_TYPE = 'image/webp';

const inferMimeType = (format?: string | null, filePath?: string): string => {
  if (format) {
    const normalized = format.toLowerCase();
    if (FORMAT_MIME_TYPE[normalized]) {
      return FORMAT_MIME_TYPE[normalized];
    }
  }
  if (filePath) {
    const ext = path.extname(filePath).replace('.', '').toLowerCase();
    if (FORMAT_MIME_TYPE[ext]) {
      return FORMAT_MIME_TYPE[ext];
    }
  }
  return DEFAULT_MIME_TYPE;
};

const readScreenshotAsImageContent = async (
  screenshotPath: string,
  format?: string | null
): Promise<{ data: string; mimeType: string } | null> => {
  try {
    const buffer = await fs.readFile(screenshotPath);
    const mimeType = inferMimeType(format, screenshotPath);
    return {
      data: buffer.toString('base64'),
      mimeType,
    };
  } catch (error) {
    console.warn(`⚠️ [DesktopViewScreens] Failed to read screenshot ${screenshotPath}:`, error);
    return null;
  }
};

export class DesktopViewScreensTool extends BaseDesktopTool {
  get id(): string {
    return '1p_desktop_view_screens';
  }

  get name(): string {
    return '1p_desktop_view_screens';
  }

  get description(): string {
    return 'Capture the current state of every connected display and return per-screen screenshots plus metadata. Ideal for multi-monitor diagnostics or verifying desktop-wide automations. Each capture now includes an embedded MCP image plus the session-asset URI for downstream annotation workflows.';
  }

  get shortDescription(): string {
    return 'Capture all desktop displays';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        format: {
          type: 'string',
          enum: ['webp', 'png', 'jpg'],
          description: 'Screenshot format for each display capture (default: webp).',
          default: 'webp',
        },
      },
    };
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.checkMacOS();

    const reusedFrames = await this.collectLiveStreamFrames(context);
    if (reusedFrames.length > 0) {
      const lines: string[] = [];
      lines.push(
        `Reused ${reusedFrames.length} desktop stream frame${
          reusedFrames.length === 1 ? '' : 's'
        }:\n`
      );

      reusedFrames.forEach(frame => {
        const label = frame.label ?? `Display${frame.displayId ?? ''}`;
        lines.push(`**${label}**`);
        if (frame.bounds) {
          lines.push(
            `- Bounds: x:${frame.bounds.x}, y:${frame.bounds.y}, width:${frame.bounds.width}, height:${frame.bounds.height}`
          );
        }
        const screenshotRef =
          frame.sessionAssetUri ?? frame.screenshotPath ?? frame.localPath ?? 'Unavailable';
        lines.push(`- Screenshot: \`${screenshotRef}\``);
        lines.push('');
      });

      const metadata = {
        displays: reusedFrames.map(frame => ({
          displayId: frame.displayId,
          streamId: frame.streamId,
          bounds: frame.bounds,
          reusedFromLiveStream: true,
          screenshotPath: frame.screenshotPath ?? null,
        })),
        reusedFromLiveStream: true,
        timestamp: new Date().toISOString(),
      };

      const displayIds = reusedFrames
        .map(frame => frame.displayId)
        .filter((id): id is number => typeof id === 'number');

      const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
        action: 'view_desktop_screens',
        source: args?.initiatedBy === 'user' ? 'user' : 'automation',
        streamKind: 'desktop',
        desktopStreamMode: 'desktop',
        desktopStreamDisplayIds: displayIds.length > 0 ? displayIds : undefined,
        desktopStreamLabel: 'Desktop Stream Snapshot',
        reusedFromLiveStream: true,
      });

      const content: NonNullable<CallToolResult['content']> = Array.isArray(baseResult.content)
        ? [...baseResult.content]
        : [];

      for (const frame of reusedFrames) {
        await this.appendScreenshotContent(content, {
          screenshotPath: frame.localPath ?? frame.screenshotPath,
          sessionAssetUri: frame.sessionAssetUri,
          format: undefined,
          meta: {
            reusedFromLiveStream: true,
            streamId: frame.streamId,
            displayId: frame.displayId,
            bounds: frame.bounds,
            metadata: frame.metadata ?? null,
            label: frame.label,
          },
        });
      }

      const finalResult = {
        ...baseResult,
        content,
        _meta: {
          ...baseResult._meta,
          action: 'view_screens',
          displayIds,
        },
      };

      // Annotate desktop live streams with the view action (reused frames path)
      if (context?.agentId && context?.sessionId && displayIds.length > 0) {
        try {
          const { deriveDesktopStreamId } = await import(
            '../../../../provider/utils/tool-event-utils'
          );
          const { LiveStreamActionService } = await import(
            '../../../../live-stream/live-stream-action-service'
          );
          const { container } = await import('tsyringe');
          const liveStreamActionService = container.resolve(LiveStreamActionService);

          // Annotate each display's stream
          for (const displayId of displayIds) {
            const streamId = deriveDesktopStreamId(context.sessionId, {
              displayId,
              metadata: finalResult._meta,
            });
            await liveStreamActionService.annotateLiveStreamWithAction(
              context.agentId,
              context.sessionId,
              streamId,
              finalResult
            );
          }
        } catch (error: any) {
          console.warn(
            `⚠️ [DesktopViewScreensTool] Failed to annotate live stream:`,
            error?.message || error
          );
        }
      }

      return finalResult;
    }

    const format: 'webp' | 'png' | 'jpg' = args?.format || 'webp';
    const displays = await this.desktopService.getDisplays();

    if (!Array.isArray(displays) || displays.length === 0) {
      return this.formatErrorResult('No connected displays were detected.');
    }

    const captures = [] as Array<{
      displayId: number;
      primary: boolean;
      bounds: { x: number; y: number; width: number; height: number };
      screenshot: {
        filename: string;
        format: 'webp' | 'png' | 'jpg';
        screenshotPath: string;
        artifactPath?: string;
        screenshotSessionAssetUri?: string;
        vision?: {
          indexPath: string;
          sessionAssetUri?: string;
          payload: ScreenVisionPayload;
        } | null;
      };
    }>;

    for (const display of displays) {
      try {
        const capture = await this.captureDisplayScreenshot(display, context, {
          format,
          recordLatest: Boolean(display.primary),
        });

        captures.push({
          displayId: display.id,
          primary: Boolean(display.primary),
          bounds: { ...display.bounds },
          screenshot: {
            filename: capture.filename,
            format: capture.format,
            screenshotPath: capture.screenshotPath,
            artifactPath: capture.artifactPath,
            screenshotSessionAssetUri: capture.screenshotSessionAssetUri,
            vision: capture.vision
              ? {
                  indexPath: capture.vision.indexPath,
                  sessionAssetUri:
                    capture.vision.sessionAssetUri ??
                    this.toSessionAssetUri(capture.vision.indexPath),
                  payload: capture.vision.payload,
                }
              : null,
          },
        });
      } catch (error: any) {
        return this.formatErrorResult(
          `Failed to capture display ${display.id}: ${error?.message || error}`,
          {
            displayId: display.id,
            bounds: display.bounds,
            format,
          }
        );
      }
    }

    const lines: string[] = [];
    lines.push(`Captured ${captures.length} display${captures.length === 1 ? '' : 's'}:\n`);

    for (const capture of captures) {
      const bounds = capture.bounds;
      const screenshotRef = capture.screenshot.screenshotPath ?? 'Unavailable';
      const label = capture.primary ? ' (Primary)' : '';
      const visionIndexPath = capture.screenshot.vision?.indexPath ?? null;
      lines.push(`**Display ${capture.displayId}${label}**`);
      lines.push(
        `- Bounds: x:${bounds.x}, y:${bounds.y}, width:${bounds.width}, height:${bounds.height}`
      );
      if (screenshotRef) {
        lines.push(`- Screenshot: \`${screenshotRef}\``);
        lines.push('  ℹ️ Use 1p_terminal_read to inspect this display (≤100KB per file).');
      }
      if (visionIndexPath) {
        lines.push(`- Elements JSON: \`${visionIndexPath}\``);
      }
      lines.push('');
    }

    const displayIds = captures.map(capture => capture.displayId);
    const metadata = {
      displays: captures.map(capture => ({
        displayId: capture.displayId,
        primary: capture.primary,
        bounds: capture.bounds,
        screenshot: capture.screenshot,
      })),
      format,
      timestamp: new Date().toISOString(),
    };

    const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
      action: 'view_desktop_screens',
      source: args?.initiatedBy === 'user' ? 'user' : 'automation',
      streamKind: 'desktop',
      desktopStreamMode: 'desktop',
      desktopStreamDisplayIds: displayIds,
      desktopStreamLabel: 'Desktop Screen',
    });

    // Mirror each capture for downstream viewing
    const content: NonNullable<CallToolResult['content']> = Array.isArray(baseResult.content)
      ? [...baseResult.content]
      : [];

    for (const capture of captures) {
      await this.appendScreenshotContent(content, {
        screenshotPath: capture.screenshot.screenshotPath,
        format: capture.screenshot.format,
        sessionAssetUri: capture.screenshot.screenshotSessionAssetUri,
        meta: {
          displayId: capture.displayId,
          primary: capture.primary,
          bounds: capture.bounds,
          source: 'desktop_view',
        },
        vision: capture.screenshot.vision ?? undefined,
      });
    }

    const finalResult = {
      ...baseResult,
      content,
      _meta: {
        ...baseResult._meta,
        action: 'view_screens',
        displayIds,
      },
    };

    // Annotate desktop live streams with the view action
    if (context?.agentId && context?.sessionId && displayIds.length > 0) {
      try {
        const { deriveDesktopStreamId } = await import(
          '../../../../provider/utils/tool-event-utils'
        );
        const { LiveStreamActionService } = await import(
          '../../../../live-stream/live-stream-action-service'
        );
        const { container } = await import('tsyringe');
        const liveStreamActionService = container.resolve(LiveStreamActionService);

        // Annotate each display's stream
        for (const displayId of displayIds) {
          const streamId = deriveDesktopStreamId(context.sessionId, {
            displayId,
            metadata: finalResult._meta,
          });
          await liveStreamActionService.annotateLiveStreamWithAction(
            context.agentId,
            context.sessionId,
            streamId,
            finalResult
          );
        }
      } catch (error: any) {
        console.warn(
          `⚠️ [DesktopViewScreensTool] Failed to annotate live stream:`,
          error?.message || error
        );
      }
    }

    return finalResult;
  }

  private async appendScreenshotContent(
    target: NonNullable<CallToolResult['content']>,
    params: {
      screenshotPath?: string | null;
      format?: string | null;
      sessionAssetUri?: string | null;
      meta?: Record<string, unknown> | null;
      vision?: {
        indexPath: string;
        sessionAssetUri?: string;
        payload: ScreenVisionPayload;
      };
    }
  ): Promise<void> {
    if (!params.screenshotPath) {
      return;
    }

    const resolvedSessionAsset =
      (params.sessionAssetUri && params.sessionAssetUri.trim().length > 0
        ? params.sessionAssetUri
        : this.toSessionAssetUri(params.screenshotPath)) ?? undefined;

    const imageContent = await readScreenshotAsImageContent(
      params.screenshotPath,
      params.format ?? undefined
    );

    const sharedMeta = {
      ...(params.meta ?? {}),
      screenshotPath: params.screenshotPath,
      sessionAssetUri: resolvedSessionAsset,
    } as Record<string, unknown>;

    if (imageContent) {
      target.push({
        type: 'image',
        data: imageContent.data,
        mimeType: imageContent.mimeType,
        _meta: sharedMeta,
      });
    }

    const resourceUri = resolvedSessionAsset ?? params.screenshotPath;
    if (resourceUri) {
      const fallbackMime = inferMimeType(
        params.format ?? undefined,
        params.screenshotPath ?? undefined
      );
      const resourcePayload = imageContent
        ? {
            uri: resourceUri,
            blob: imageContent.data,
            mimeType: imageContent.mimeType,
          }
        : {
            uri: resourceUri,
            text: 'Screenshot persisted to session assets.',
            mimeType: fallbackMime,
          };

      target.push({
        type: 'resource',
        resource: resourcePayload,
        _meta: sharedMeta,
      });
    }

    if (params.vision?.indexPath) {
      const visionUri =
        params.vision.sessionAssetUri ??
        this.toSessionAssetUri(params.vision.indexPath) ??
        params.vision.indexPath;
      if (visionUri) {
        target.push({
          type: 'resource_link',
          name: 'Elements JSON (index.json)',
          uri: visionUri,
          description: 'Structured UI map extracted from the captured display (index.json).',
          _meta: {
            ...sharedMeta,
            type: 'vision_index',
            visionIndexPath: params.vision.indexPath,
            visionSummary: params.vision.payload.analysisSummary,
            visionElementCount: params.vision.payload.elements.length,
          },
        });
      }
    }
  }

  private async collectLiveStreamFrames(context?: ToolExecutionContext): Promise<
    Array<{
      streamId: string;
      displayId: number | null;
      label: string | null;
      localPath?: string;
      sessionAssetUri?: string;
      screenshotPath?: string;
      bounds?: { x: number; y: number; width: number; height: number } | null;
      metadata?: Record<string, unknown> | null;
    }>
  > {
    if (!context?.agentId || !context?.sessionId) {
      return [];
    }

    try {
      const liveStreamStateService =
        container.resolve<LiveStreamStateService>(LiveStreamStateService);
      const state = liveStreamStateService.loadState(context.agentId, context.sessionId);
      const entries = Object.entries(state ?? {});

      const frames: Array<{
        streamId: string;
        displayId: number | null;
        label: string | null;
        localPath?: string;
        sessionAssetUri?: string;
        screenshotPath?: string;
        bounds?: { x: number; y: number; width: number; height: number } | null;
        metadata?: Record<string, unknown> | null;
      }> = [];

      for (const [streamId, rawEntry] of entries) {
        const entry = rawEntry as Record<string, any>;
        if (!entry || entry.streamType !== 'desktop') {
          continue;
        }
        const media = entry.media as Record<string, any> | undefined;
        if (!media || media.kind !== 'image') {
          continue;
        }

        const metadata =
          media.metadata && typeof media.metadata === 'object'
            ? (media.metadata as Record<string, unknown>)
            : entry.media?.metadata && typeof entry.media.metadata === 'object'
              ? (entry.media.metadata as Record<string, unknown>)
              : null;

        const localPath =
          (metadata?.previewFrameLocalPath as string | undefined)?.trim?.() ||
          (metadata?.localPath as string | undefined)?.trim?.();

        if (!localPath) {
          continue;
        }

        const displayId = (() => {
          if (typeof metadata?.displayId === 'number') {
            return metadata.displayId as number;
          }
          const match = streamId.match(/display(\d+)/i);
          return match ? Number.parseInt(match[1], 10) : null;
        })();

        const bounds =
          metadata && typeof metadata === 'object' && metadata.bounds
            ? (metadata.bounds as { x: number; y: number; width: number; height: number })
            : null;

        const screenshotPath =
          (metadata?.previewFrameSharedPath as string | undefined) ??
          (metadata?.sharedPath as string | undefined);

        const sessionAssetUri = (() => {
          if (
            typeof metadata?.sessionAssetUri === 'string' &&
            metadata.sessionAssetUri.trim().length > 0
          ) {
            return metadata.sessionAssetUri.trim();
          }
          return this.toSessionAssetUri(localPath);
        })();

        frames.push({
          streamId,
          displayId,
          label:
            (metadata?.streamLabel as string | undefined) ??
            (entry.title as string | undefined) ??
            (displayId !== null ? `Display ${displayId}` : null),
          localPath,
          sessionAssetUri,
          screenshotPath,
          bounds,
          metadata,
        });
      }

      frames.sort((a, b) => {
        const aDisplay = typeof a.displayId === 'number' ? a.displayId : Number.MAX_SAFE_INTEGER;
        const bDisplay = typeof b.displayId === 'number' ? b.displayId : Number.MAX_SAFE_INTEGER;
        if (aDisplay !== bDisplay) {
          return aDisplay - bDisplay;
        }
        return a.streamId.localeCompare(b.streamId);
      });

      return frames;
    } catch (error) {
      console.warn('⚠️ [DesktopViewScreensTool] Failed to reuse live stream frames:', error);
      return [];
    }
  }
}
