import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import * as fs from 'fs/promises';

import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { LiveStreamStateService } from '../../../../live-stream/live-stream-state-service';

export class DesktopViewScreensTool extends BaseDesktopTool {
  get id(): string {
    return '1p_desktop_view_screens';
  }

  get name(): string {
    return '1p_desktop_view_screens';
  }

  get description(): string {
    return 'Capture the current state of every connected display and return per-screen screenshots plus metadata. Ideal for multi-monitor diagnostics or verifying desktop-wide automations.';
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
          enum: ['png', 'jpg'],
          description: 'Screenshot format for each display capture (default: png).',
          default: 'png',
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
        if (frame.sessionAssetUri) {
          lines.push(`- Session asset: \`${frame.sessionAssetUri}\``);
        }
        lines.push('');
      });

      const metadata = {
        displays: reusedFrames.map(frame => ({
          displayId: frame.displayId,
          streamId: frame.streamId,
          bounds: frame.bounds,
          reusedFromLiveStream: true,
          sessionAssetUri: frame.sessionAssetUri ?? null,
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

      baseResult.content = baseResult.content ?? [];
      reusedFrames.forEach(frame => {
        baseResult.content!.push({
          type: 'image',
          mimeType: frame.mimeType,
          data: frame.base64,
          description: frame.label ?? undefined,
          _meta: {
            source: 'desktop_stream',
            streamId: frame.streamId,
            displayId: frame.displayId,
            sessionAssetUri: frame.sessionAssetUri,
            sharedPath: frame.sharedPath,
            metadata: frame.metadata ?? null,
          },
        } as any);
      });

      return baseResult;
    }

    const format: 'png' | 'jpg' = args?.format === 'png' ? 'png' : 'jpg';
    const displays = await this.desktopService.getDisplays();

    if (!Array.isArray(displays) || displays.length === 0) {
      return this.formatErrorResult('No connected displays were detected.');
    }

    const captures = [] as Array<{
      displayId: number;
      primary: boolean;
      bounds: { x: number; y: number; width: number; height: number };
      screenshot: {
        fileUri: string;
        sessionAssetUri?: string;
        sharedPath?: string;
        assetPath?: string;
        filename: string;
        format: 'png' | 'jpg';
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
            fileUri: capture.fileUri,
            sessionAssetUri: capture.sessionAssetUri,
            sharedPath: capture.sharedPath,
            assetPath: capture.assetPath,
            filename: capture.filename,
            format: capture.format,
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
      const screenshotRef =
        capture.screenshot.sessionAssetUri ?? capture.screenshot.sharedPath ?? capture.screenshot.fileUri;
      const label = capture.primary ? ' (Primary)' : '';
      lines.push(`**Display ${capture.displayId}${label}**`);
      lines.push(
        `- Bounds: x:${bounds.x}, y:${bounds.y}, width:${bounds.width}, height:${bounds.height}`
      );
      if (screenshotRef) {
        lines.push(`- Screenshot: \`${screenshotRef}\``);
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

    return this.formatSuccessResult(lines.join('\n'), metadata, {
      action: 'view_desktop_screens',
      source: args?.initiatedBy === 'user' ? 'user' : 'automation',
      streamKind: 'desktop',
      desktopStreamMode: 'desktop',
      desktopStreamDisplayIds: displayIds,
      desktopStreamLabel: 'Desktop Screen',
    });
  }

  private async collectLiveStreamFrames(
    context?: ToolExecutionContext
  ): Promise<
    Array<{
      streamId: string;
      displayId: number | null;
      label: string | null;
      base64: string;
      mimeType: string;
      sessionAssetUri?: string;
      sharedPath?: string;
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
        base64: string;
        mimeType: string;
        sessionAssetUri?: string;
        sharedPath?: string;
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

        let base64: string;
        try {
          const buffer = await fs.readFile(localPath);
          base64 = buffer.toString('base64');
        } catch (error) {
          console.warn(
            `⚠️ [DesktopViewScreensTool] Failed to read live stream frame from ${localPath}:`,
            error
          );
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

        frames.push({
          streamId,
          displayId,
          label:
            (metadata?.streamLabel as string | undefined) ??
            (entry.title as string | undefined) ??
            (displayId !== null ? `Display ${displayId}` : null),
          base64,
          mimeType:
            typeof media.mimeType === 'string' && media.mimeType.trim().length > 0
              ? media.mimeType
              : 'image/png',
          sessionAssetUri:
            (metadata?.previewFramePath as string | undefined) ??
            (typeof media.path === 'string' ? media.path : undefined),
          sharedPath:
            (metadata?.previewFrameSharedPath as string | undefined) ??
            (metadata?.sharedPath as string | undefined),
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
      console.warn(
        '⚠️ [DesktopViewScreensTool] Failed to reuse live stream frames:',
        error
      );
      return [];
    }
  }
}
