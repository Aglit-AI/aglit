import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import type { ScreenVisionPayload } from '../../../../vision/screen-vision-service';
import {
  analyzeImageAttachment,
  prepareImageAttachment,
} from '../../common/capture-analysis-helper';

export class DesktopVisualAnalysisTool extends BaseDesktopTool {
  get id(): string {
    return '1p_desktop_visual_analysis';
  }

  get name(): string {
    return '1p_desktop_visual_analysis';
  }

  get description(): string {
    return 'Capture all displays only when targeted tools (browser/app visual analysis, automation hooks) cannot answer the question. This runs a full-desktop screenshot through an LLM, so treat it as an expensive last resort for confirming complex UI states.';
  }

  get shortDescription(): string {
    return 'Desktop-wide visual analysis';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Visual Analysis'];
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
        query: {
          type: 'string',
          description:
            'What do you need to verify from this desktop capture? Example: "Is the security prompt still open on display 1?" Be concise and specific.',
        },
      },
      required: ['query'],
    };
  }

  validateArgs(args: any): void {
    if (args?.format && !['webp', 'png', 'jpg'].includes(args.format)) {
      throw new Error('format must be one of: webp, png, jpg');
    }
    if (typeof args?.query !== 'string' || args.query.trim().length === 0) {
      throw new Error('query is required and must describe the verification you need.');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.checkMacOS();
    this.validateArgs(args);

    if (!context?.agentId || !context?.sessionId) {
      return this.formatErrorResult('Session context is required to capture desktop screens.');
    }

    const activeContext = context as ToolExecutionContext & { agentId: string; sessionId: string };
    const query: string = args.query.trim();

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

      lines.push(`Query: ${query}`);
      lines.push(
        '',
        'Screenshots analyzed by this tool are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.',
        'Prefer targeted DOM/app helpers before taking full-desktop captures.'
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
        query,
        streamLabel,
        visualTarget: 'desktop',
      };

      const displayIds = reusedFrames
        .map(frame => frame.displayId)
        .filter((id): id is number => typeof id === 'number');

      const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
        action: 'visual_analysis',
        visualTarget: 'desktop',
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
      let analysisFailure: string | undefined;

      const firstFrameWithPath = reusedFrames.find(frame =>
        (frame.localPath ?? frame.screenshotPath)?.trim?.()
      );

      if (
        !firstFrameWithPath ||
        !(firstFrameWithPath.localPath || firstFrameWithPath.screenshotPath)
      ) {
        return this.formatErrorResult(
          'Reused live-stream frames were found, but no accessible screenshot path could be located. Try capturing again.',
          { reusedFrames: reusedFrames.length }
        );
      }

      try {
        const preparedAttachment = await prepareImageAttachment(
          firstFrameWithPath.localPath ?? firstFrameWithPath.screenshotPath!,
          { initialQuality: 65, minQuality: 35, qualityStep: 10 }
        );

        const analysisAnswer = await analyzeImageAttachment({
          agentId: activeContext.agentId,
          sessionId: activeContext.sessionId,
          query,
          attachmentLabel:
            firstFrameWithPath.label ??
            (typeof firstFrameWithPath.displayId === 'number'
              ? `Display ${firstFrameWithPath.displayId}`
              : 'Desktop display'),
          attachment: preparedAttachment,
          promptPreamble:
            'You are being invoked via `1p_desktop_visual_analysis` to answer a question about a desktop capture.',
          extraContextLines: [
            typeof firstFrameWithPath.displayId === 'number'
              ? `Display ID: ${firstFrameWithPath.displayId}`
              : null,
            firstFrameWithPath.bounds
              ? `Bounds: x:${firstFrameWithPath.bounds.x}, y:${firstFrameWithPath.bounds.y}, width:${firstFrameWithPath.bounds.width}, height:${firstFrameWithPath.bounds.height}`
              : null,
          ].filter(Boolean) as string[],
        });

        content.unshift({
          type: 'text',
          text: [`🧠 Desktop analysis for query:\n${query}`, '', analysisAnswer].join('\n'),
        });
      } catch (analysisError: any) {
        console.error(
          `❌ [DesktopVisualAnalysis] Analysis failed for reused frame in session ${activeContext.sessionId}:`,
          analysisError
        );
        analysisFailure = analysisError?.message || String(analysisError);
        content.unshift({
          type: 'text',
          text: `⚠️ Reused ${reusedFrames.length} frame${reusedFrames.length === 1 ? '' : 's'}, but the helper failed (${analysisFailure}). Review the capture metadata below or retry once the delegated model is available.`,
        });
      }

      const finalMeta: Record<string, unknown> = {
        ...(baseResult._meta ?? {}),
        action: 'visual_analysis',
        visualTarget: 'desktop',
        displayIds,
        query,
        analysisFailure,
      };
      finalMeta.skipAutoAnnotation = true;

      const finalResult = {
        ...baseResult,
        content,
        _meta: finalMeta,
      };

      // Annotate desktop live streams with the view action (reused frames path)
      if (context?.agentId && context?.sessionId && displayIds.length > 0) {
        try {
          const { deriveDesktopStreamId } = await import(
            '../../../../provider/utils/tool-event-utils'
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
            `⚠️ [DesktopVisualAnalysisTool] Failed to annotate live stream:`,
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
        lines.push('  ℹ️ Screenshot stored under session assets for manual review if needed.');
      }
      if (visionIndexPath) {
        lines.push(`- Elements JSON: \`${visionIndexPath}\``);
      }
      lines.push('');
    }

    lines.push(`Query: ${query}`);
    lines.push(
      '',
      'Screenshots analyzed by this tool are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.',
      'Prefer targeted DOM/app helpers before taking full-desktop captures.'
    );

    const displayIds = captures.map(capture => capture.displayId);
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
      query,
      streamLabel,
      visualTarget: 'desktop',
    };

    const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
      action: 'visual_analysis',
      visualTarget: 'desktop',
      source: args?.initiatedBy === 'user' ? 'user' : 'automation',
      streamKind: 'desktop',
      desktopStreamMode: 'desktop',
      desktopStreamDisplayIds: displayIds,
      desktopStreamLabel: 'Desktop Screen',
    });

    const content: NonNullable<CallToolResult['content']> = Array.isArray(baseResult.content)
      ? [...baseResult.content]
      : [];
    let analysisFailure: string | undefined;

    const primaryCapture = captures[0];
    if (!primaryCapture?.screenshot?.screenshotPath) {
      return this.formatErrorResult(
        'Captured the desktop displays, but no screenshot path was returned for the primary capture. Try again.',
        { format }
      );
    }

    try {
      const preparedAttachment = await prepareImageAttachment(
        primaryCapture.screenshot.screenshotPath,
        { initialQuality: 65, minQuality: 35, qualityStep: 10 }
      );

      const analysisAnswer = await analyzeImageAttachment({
        agentId: activeContext.agentId,
        sessionId: activeContext.sessionId,
        query,
        attachmentLabel: primaryCapture.primary
          ? 'Primary display'
          : `Display ${primaryCapture.displayId}`,
        attachment: preparedAttachment,
        promptPreamble:
          'You are being invoked via `1p_desktop_visual_analysis` to answer a question about a desktop capture.',
        extraContextLines: [
          `Display ID: ${primaryCapture.displayId}`,
          `Bounds: x:${primaryCapture.bounds.x}, y:${primaryCapture.bounds.y}, width:${primaryCapture.bounds.width}, height:${primaryCapture.bounds.height}`,
        ],
      });

      content.unshift({
        type: 'text',
        text: [`🧠 Desktop analysis for query:\n${query}`, '', analysisAnswer].join('\n'),
      });
    } catch (analysisError: any) {
      console.error(
        `❌ [DesktopVisualAnalysis] Analysis failed for primary capture in session ${activeContext.sessionId}:`,
        analysisError
      );
      analysisFailure = analysisError?.message || String(analysisError);
      content.unshift({
        type: 'text',
        text: `⚠️ Captured the desktop displays, but the delegated analysis failed (${analysisFailure}). Use the metadata below or rerun when helpers are available.`,
      });
    }

    const finalMeta: Record<string, unknown> = {
      ...(baseResult._meta ?? {}),
      action: 'visual_analysis',
      visualTarget: 'desktop',
      displayIds,
      query,
      analysisFailure,
    };
    finalMeta.skipAutoAnnotation = true;

    const finalResult = {
      ...baseResult,
      content,
      _meta: finalMeta,
    };

    // Annotate desktop live streams with the view action
    if (context?.agentId && context?.sessionId && displayIds.length > 0) {
      try {
        const { deriveDesktopStreamId } = await import(
          '../../../../provider/utils/tool-event-utils'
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
          `⚠️ [DesktopVisualAnalysisTool] Failed to annotate live stream:`,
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
      console.warn('⚠️ [DesktopVisualAnalysisTool] Failed to reuse live stream frames:', error);
      return [];
    }
  }
}
