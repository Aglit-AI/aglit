import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

type StreamFrame = {
  type: 'visual' | 'terminal' | 'file' | 'video';
  path?: string;
  text?: string;
  timestamp: number;
};

type SnapshotEntry = {
  streamId: string;
  displayName?: string;
  alias?: string;
  windowName?: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  type?: string;
  sessionId?: string;
  agentId?: string;
  status?: 'running' | 'ended' | 'error';
  frames?: StreamFrame[];
  updatedAt?: number;
  timestamp?: number;
  createdAt?: number;
};

type SerializedStream = {
  streamId: string;
  title: string;
  displayName?: string;
  alias?: string;
  streamType: string;
  status: 'running' | 'ended' | 'error';
  latestFramePath?: string | null;
  frameCount: number;
  updatedAt: number;
};

export class ViewLiveStreamsTool extends BaseTool {
  constructor(private readonly liveStreamStateService: StreamStateRepository) {
    super();
  }

  get id(): string {
    return 'p1_system_view_live_streams';
  }

  get name(): string {
    return 'p1_system_view_live_streams';
  }

  get description(): string {
    return 'Return the current live stream snapshot metadata, including session asset references for any captured frames.';
  }

  get shortDescription(): string {
    return 'List live streams with session assets';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(args: any, context?: ToolExecutionContext) {
    if (!context?.agentId || !context?.sessionId) {
      return this.createErrorResult(
        'Cannot list live streams without an active agent and session context.'
      );
    }

    try {
      if (args?.action === 'update_live_stream') {
        return this.updateLiveStream(args, context);
      }

      const state = this.liveStreamStateService.loadStateWithFrames(
        context.agentId,
        context.sessionId
      );
      const streams = Object.values(state ?? {}) as SnapshotEntry[];

      if (streams.length === 0) {
        return this.createSuccessResult(
          { streams: [] },
          'ℹ️ No live streams are currently available for this session.'
        );
      }

      const serialized: SerializedStream[] = streams.map(stream => {
        const streamId = stream.streamId;
        const displayName =
          typeof stream.displayName === 'string' && stream.displayName.trim().length > 0
            ? stream.displayName.trim()
            : undefined;
        const alias =
          typeof stream.alias === 'string' && stream.alias.trim().length > 0
            ? stream.alias.trim()
            : undefined;
        const title =
          displayName || (stream.windowName && stream.windowName.trim()) || 'Live Stream';
        const streamType = stream.appId ?? 'other';
        const status = stream.status ?? 'running';
        const updatedAt =
          typeof stream.updatedAt === 'number' && Number.isFinite(stream.updatedAt)
            ? stream.updatedAt
            : Date.now();

        const frames = Array.isArray(stream.frames) ? stream.frames : [];
        const lastFrame = frames[frames.length - 1];
        const latestFramePath = lastFrame?.path ?? null;

        return {
          streamId,
          title,
          ...(displayName ? { displayName } : {}),
          ...(alias ? { alias } : {}),
          streamType,
          status,
          latestFramePath,
          frameCount: frames.length,
          updatedAt,
        };
      });

      const lines = serialized.map(stream => {
        const assetSrc = stream.latestFramePath ?? 'N/A';
        const aliasSuffix = stream.alias ? `, alias: ${stream.alias}` : '';
        return `- ${stream.title} (${stream.streamType}${aliasSuffix}, status: ${stream.status}, frames: ${stream.frameCount}) → ${assetSrc}`;
      });

      const message = [
        `📺 **Active Live Streams (${serialized.length})**`,
        ...lines,
        '',
        'Each entry includes the latest frame path and frame count.',
      ].join('\n');

      return this.createSuccessResult({ streams: serialized }, message);
    } catch (error: any) {
      return this.createErrorResult(error?.message || 'Failed to list live streams');
    }
  }

  private updateLiveStream(args: any, context: ToolExecutionContext) {
    const streamId = typeof args?.stream_id === 'string' ? args.stream_id.trim() : '';
    if (!streamId) {
      return this.createErrorResult('stream_id is required.');
    }
    const displayName =
      typeof args?.display_name === 'string' && args.display_name.trim().length > 0
        ? args.display_name.trim()
        : undefined;
    const alias =
      typeof args?.alias === 'string' && args.alias.trim().length > 0
        ? args.alias.trim()
        : undefined;
    if (!displayName && !alias) {
      return this.createErrorResult('Provide display_name, alias, or both.');
    }

    const state = this.liveStreamStateService.loadStateWithFrames(
      context.agentId!,
      context.sessionId!
    );
    const existing = state?.[streamId] as SnapshotEntry | undefined;
    if (!existing) {
      return this.createErrorResult(`Live stream not found: ${streamId}`);
    }

    this.liveStreamStateService.persistLiveStreamSnapshot(
      context.agentId!,
      context.sessionId!,
      streamId,
      {
        ...(existing as any),
        streamId,
        ...(displayName ? { displayName } : {}),
        ...(alias ? { alias } : {}),
        appId: existing.appId ?? 'other',
        appName: existing.appName ?? existing.appId ?? 'Live Stream',
        windowId: existing.windowId ?? streamId,
        windowName: existing.windowName ?? displayName ?? streamId,
        timestamp: Date.now(),
        sessionId: context.sessionId!,
        agentId: context.agentId!,
        status: existing.status ?? 'running',
        type: existing.type ?? existing.appId ?? 'desktop',
      } as any
    );

    return this.createSuccessResult(
      {
        action: 'update_live_stream',
        success: true,
        stream_id: streamId,
        ...(displayName ? { display_name: displayName } : {}),
        ...(alias ? { alias } : {}),
      },
      `Updated live stream ${streamId}${displayName ? ` display name to "${displayName}"` : ''}${alias ? ` alias to "${alias}"` : ''}.`
    );
  }
}
