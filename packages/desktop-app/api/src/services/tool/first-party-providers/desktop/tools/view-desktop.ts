import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import type { ScreenVisionPayload } from '../../../../vision/screen-vision-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool, extractReasonFromArgs } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import { DesktopService } from '../../../../core/desktop-service';

export class DesktopViewTool extends BaseDesktopTool {
  get id(): string {
    return 'p1_desktop_view';
  }

  get name(): string {
    return 'p1_desktop_view';
  }

  get description(): string {
    return 'Capture screenshots of all desktop displays with visual element detection. Returns structured UI data (index.json) without AI analysis. Use this for fast snapshots when you need element coordinates but not LLM interpretation.';
  }

  get shortDescription(): string {
    return 'Desktop screenshot with element detection';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'View'];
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
        reason: {
          type: 'string',
          description:
            'Brief explanation of why you are capturing this screenshot (e.g. "checking current desktop state", "verifying window layout").',
        },
        format: {
          type: 'string',
          enum: ['webp', 'png', 'jpg'],
          description: 'Screenshot format for each display capture (default: webp).',
          default: 'webp',
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    if (args?.format && !['webp', 'png', 'jpg'].includes(args.format)) {
      throw new Error('format must be one of: webp, png, jpg');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.checkMacOS();
    this.validateArgs(args);

    if (!context?.agentId || !context?.sessionId) {
      return this.formatErrorResult('Session context is required to capture desktop screens.');
    }

    const reason: string = extractReasonFromArgs(args, '');
    const toolReason = reason || 'View desktop';

    const reusedFrames = await this.collectLiveStreamFrames(context);
    const accessibilityTree = await this.fetchFrontmostAccessibilityTree().catch(() => null);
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

      lines.push(
        'Screenshots are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.'
      );

      const captureTimestamp = new Date();
      const timestampIso = captureTimestamp.toISOString();
      const streamLabel = `Desktop ${timestampIso.substring(11, 19)}`;

      const metadata = {
        displays: reusedFrames.map(frame => ({
          displayId: frame.displayId,
          streamId: frame.streamId,
          bounds: frame.bounds,
          reusedFromLiveStream: true,
          screenshotPath: frame.screenshotPath ?? null,
        })),
        reusedFromLiveStream: true,
        timestamp: timestampIso,
        streamLabel,
        visualTarget: 'desktop',
        accessibilityTree,
      };

      const displayIds = reusedFrames
        .map(frame => frame.displayId)
        .filter((id): id is number => typeof id === 'number');

      // Generate desktop label from display IDs (e.g., "Desktop #1")
      const desktopLabel =
        displayIds.length === 1
          ? `Desktop #${displayIds[0]}`
          : displayIds.length > 1
            ? `Desktop ${displayIds.map(id => `#${id}`).join(', ')}`
            : 'Desktop';

      const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
        action: 'view_desktop',
        visualTarget: 'desktop',
        toolReason,
        source: args?.initiatedBy === 'user' ? 'user' : 'automation',
        streamKind: 'desktop',
        desktopStreamMode: 'desktop',
        desktopStreamDisplayIds: displayIds.length > 0 ? displayIds : undefined,
        desktopStreamLabel: desktopLabel,
        reusedFromLiveStream: true,
      });

      const content: NonNullable<CallToolResult['content']> = Array.isArray(baseResult.content)
        ? [...baseResult.content]
        : [];

      const finalMeta: Record<string, unknown> = {
        ...(baseResult._meta ?? {}),
        action: 'view_desktop',
        visualTarget: 'desktop',
        toolReason,
        displayIds,
        // Include primary displayId at top level for frontend stream matching
        displayId: displayIds[0],
        display: displayIds[0],
        accessibilityTree,
      };

      const finalResult = {
        ...baseResult,
        content,
        _meta: finalMeta,
      };

      // Annotate desktop live streams with the view action (reused frames path)
      if (context?.agentId && context?.sessionId && displayIds.length > 0) {
        try {
          const { deriveDesktopStreamId } = await import(
            '../../../../provider/support/tool-event-service'
          );
          const { LiveStreamControllerService } = await import(
            '../../../../live-stream/live-stream-controller-service'
          );
          const { container } = await import('tsyringe');
          const streamControllerService = container.resolve(LiveStreamControllerService);
          const desktopService = container.resolve<DesktopService>(DesktopService);

          // Annotate each display's stream
          for (const displayId of displayIds) {
            const streamId = deriveDesktopStreamId(context.sessionId, {
              displayId,
              metadata: finalResult._meta,
            });
            desktopService.touchStreamActivity(context.agentId, context.sessionId, streamId);
            await streamControllerService.annotateStreamAction({
              agentId: context.agentId,
              sessionId: context.sessionId,
              streamId,
              streamType: 'desktop',
              toolResult: finalResult,
            });
          }
        } catch (error: any) {
          console.warn(
            `⚠️ [DesktopViewTool] Failed to annotate live stream:`,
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
      displayId: string;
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
        lines.push('  ℹ️ Screenshot stored under session assets for manual review if needed.');
      }
      if (visionIndexPath) {
        lines.push(`- Elements JSON: \`${visionIndexPath}\``);
      }
      lines.push('');
    }

    lines.push(
      'Screenshots are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.'
    );

    const displayIds = captures.map(capture => capture.displayId);
    const primaryDisplayId = displayIds.length === 1 ? displayIds[0] : undefined;
    const captureTimestamp = new Date();
    const timestampIso = captureTimestamp.toISOString();
    const streamLabel = `Desktop ${timestampIso.substring(11, 19)}`;

    const metadata = {
      displays: captures.map(capture => ({
        displayId: capture.displayId,
        primary: capture.primary,
        bounds: capture.bounds,
        screenshot: capture.screenshot,
      })),
      format,
      timestamp: timestampIso,
      streamLabel,
      visualTarget: 'desktop',
      accessibilityTree,
      ...(primaryDisplayId !== undefined
        ? { displayId: primaryDisplayId, screenId: primaryDisplayId }
        : {}),
    };

    const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
      action: 'view_desktop',
      visualTarget: 'desktop',
      toolReason,
      source: args?.initiatedBy === 'user' ? 'user' : 'automation',
      streamKind: 'desktop',
      desktopStreamMode: 'desktop',
      desktopStreamDisplayIds: displayIds,
      desktopStreamLabel:
        displayIds.length === 1
          ? `Desktop #${displayIds[0]}`
          : `Desktop ${displayIds.map(id => `#${id}`).join(', ')}`,
    });

    const content: NonNullable<CallToolResult['content']> = Array.isArray(baseResult.content)
      ? [...baseResult.content]
      : [];

    const finalMeta: Record<string, unknown> = {
      ...(baseResult._meta ?? {}),
      action: 'view_desktop',
      visualTarget: 'desktop',
      toolReason,
      displayIds,
      accessibilityTree,
    };
    if (primaryDisplayId !== undefined) {
      finalMeta.displayId = primaryDisplayId;
      finalMeta.screenId = primaryDisplayId;
    }

    const finalResult = {
      ...baseResult,
      content,
      _meta: finalMeta,
    };

    // Annotate desktop live streams with the view action
    if (context?.agentId && context?.sessionId && displayIds.length > 0) {
      try {
        const { deriveDesktopStreamId } = await import(
          '../../../../provider/support/tool-event-service'
        );
        const { LiveStreamControllerService } = await import(
          '../../../../live-stream/live-stream-controller-service'
        );
        const { container } = await import('tsyringe');
        const streamControllerService = container.resolve(LiveStreamControllerService);

        // Annotate each display's stream
        for (const displayId of displayIds) {
          const streamId = deriveDesktopStreamId(context.sessionId, {
            displayId,
            metadata: finalResult._meta,
          });
          await streamControllerService.annotateStreamAction({
            agentId: context.agentId,
            sessionId: context.sessionId,
            streamId,
            streamType: 'desktop',
            toolResult: finalResult,
          });
        }
      } catch (error: any) {
        console.warn(
          `⚠️ [DesktopViewTool] Failed to annotate live stream:`,
          error?.message || error
        );
      }
    }

    return finalResult;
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
        container.resolve<StreamStateRepository>(StreamStateRepository);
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
      console.warn('⚠️ [DesktopViewTool] Failed to reuse live stream frames:', error);
      return [];
    }
  }

  private async fetchFrontmostAccessibilityTree(): Promise<Record<string, unknown> | null> {
    try {
      const windows = await this.desktopService.getWindows();
      if (!Array.isArray(windows) || windows.length === 0) {
        return null;
      }
      const frontmost = windows.find(win => win.isFrontmost) ?? windows[0];
      if (!frontmost?.bundleId || !frontmost?.id) {
        return null;
      }
      const windowId =
        typeof frontmost.id === 'number'
          ? frontmost.id
          : typeof frontmost.numericId === 'number'
            ? frontmost.numericId
            : null;
      if (windowId === null) {
        return null;
      }
      const treeResult = await this.desktopService.getAccessibilityTree({
        bundleId: frontmost.bundleId,
        windowId,
        maxDepth: 3,
        includeAttributes: true,
      });
      if (treeResult?.success) {
        return treeResult.tree
          ? (JSON.parse(JSON.stringify(treeResult.tree)) as Record<string, unknown>)
          : null;
      }
      return null;
    } catch (error) {
      console.warn('⚠️ [DesktopViewTool] Failed to fetch accessibility tree:', error);
      return null;
    }
  }
}
