import { LiveStreamEntry } from '@aglit-ai/types';
import { LiveStreamStateService } from '../../../../../live-stream/live-stream-state-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

type SerializedStream = {
  streamId: string;
  title: string;
  streamType: LiveStreamEntry['streamType'];
  status: LiveStreamEntry['status'];
  media: LiveStreamEntry['media'];
  recordingPath?: string | null;
  thumbnailPath?: string | null;
  updatedAt: number;
};

export class ViewLiveStreamsTool extends BaseTool {
  constructor(private readonly liveStreamStateService: LiveStreamStateService) {
    super();
  }

  get id(): string {
    return '1p_system_view_live_streams';
  }

  get name(): string {
    return '1p_system_view_live_streams';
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
      const streams = Object.values(state ?? {}) as LiveStreamEntry[];

      if (streams.length === 0) {
        return this.createSuccessResult(
          { streams: [] },
          'ℹ️ No live streams are currently available for this session.'
        );
      }

      const serialized: SerializedStream[] = streams.map(stream => ({
        streamId: stream.streamId,
        title: stream.title,
        streamType: stream.streamType,
        status: stream.status,
        media: stream.media,
        recordingPath: stream.recordingPath ?? null,
        thumbnailPath: stream.thumbnailPath ?? null,
        updatedAt: stream.updatedAt,
      }));

      const lines = serialized.map(stream => {
        const assetSrc =
          stream.media.kind === 'image' || stream.media.kind === 'video'
            ? stream.media.src ?? 'N/A'
            : stream.recordingPath ?? 'N/A';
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
