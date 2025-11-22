import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

type SnapshotMedia =
  | {
      kind: 'text';
      text?: string | null;
      format?: string | null;
      label?: string | null;
      metadata?: Record<string, unknown> | null;
    }
  | {
      kind: 'image' | 'video';
      src?: string | null;
      mimeType?: string | null;
      label?: string | null;
      metadata?: Record<string, unknown> | null;
    }
  | null
  | undefined;

type SnapshotEntry = {
  streamId: string;
  title?: string;
  streamType?: string;
  status?: 'running' | 'ended' | 'error';
  media?: SnapshotMedia;
  recordingPath?: string | null;
  thumbnailPath?: string | null;
  updatedAt?: number;
};

type SerializedStream = {
  streamId: string;
  title: string;
  streamType: string;
  status: 'running' | 'ended' | 'error';
  media: SnapshotMedia;
  recordingPath?: string | null;
  thumbnailPath?: string | null;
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
    return 'Return the current live stream snapshot metadata, including session asset references for any captured media.';
  }

  get shortDescription(): string {
    return 'List live streams with session assets';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: [],
    };
  }

  async execute(_args: any, context?: ToolExecutionContext) {
    if (!context?.agentId || !context?.sessionId) {
      return this.createErrorResult(
        'Cannot list live streams without an active agent and session context.'
      );
    }

    try {
      const state = this.liveStreamStateService.loadState(context.agentId, context.sessionId);
      const streams = Object.values(state ?? {}) as SnapshotEntry[];

      if (streams.length === 0) {
        return this.createSuccessResult(
          { streams: [] },
          'ℹ️ No live streams are currently available for this session.'
        );
      }

      const serialized: SerializedStream[] = streams.map(stream => {
        const streamId = stream.streamId;
        const title = (stream.title && stream.title.trim()) || 'Live Stream';
        const streamType = stream.streamType ?? 'other';
        const status = stream.status ?? 'running';
        const updatedAt =
          typeof stream.updatedAt === 'number' && Number.isFinite(stream.updatedAt)
            ? stream.updatedAt
            : Date.now();

        return {
          streamId,
          title,
          streamType,
          status,
          media: stream.media ?? null,
          recordingPath: stream.recordingPath ?? null,
          thumbnailPath: stream.thumbnailPath ?? null,
          updatedAt,
        };
      });

      const lines = serialized.map(stream => {
        const assetSrc =
          stream.media && (stream.media as any).kind === 'image'
            ? ((stream.media as { src?: string | null }).src ?? 'N/A')
            : stream.media && (stream.media as any).kind === 'video'
              ? ((stream.media as { src?: string | null }).src ?? 'N/A')
              : (stream.recordingPath ?? 'N/A');
        return `- ${stream.title} (${stream.streamType}, status: ${stream.status}) → ${assetSrc}`;
      });

      const message = [
        `📺 **Active Live Streams (${serialized.length})**`,
        ...lines,
        '',
        'Each entry includes the `media` metadata with the best available session asset reference.',
      ].join('\n');

      return this.createSuccessResult({ streams: serialized }, message);
    } catch (error: any) {
      return this.createErrorResult(error?.message || 'Failed to list live streams');
    }
  }
}
