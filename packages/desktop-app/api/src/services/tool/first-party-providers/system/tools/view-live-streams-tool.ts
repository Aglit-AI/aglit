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
  visible: boolean;
  missingDisplayName: boolean;
};

const LIVE_STREAM_AGENT_HINT =
  'Use p1_livestream action="view" frequently while debugging stream/session issues. When talking to the user, refer to streams by displayName or alias when available; if a stream lacks a display name, call p1_livestream action="update" with stream_id and display_name to label why that resource is open.';

const buildMissingDisplayNameWarning = (streams: SerializedStream[]): string | null => {
  const missing = streams.filter(stream => stream.missingDisplayName);
  if (missing.length === 0) {
    return null;
  }
  const names = missing
    .map(stream => `${stream.streamId}${stream.alias ? ` (${stream.alias})` : ''}`)
    .join(', ');
  return `Some live streams are missing display names: ${names}. Set display_name with p1_livestream action="update" so the user and future debugging can understand why each resource is open.`;
};

export class ViewLiveStreamsTool extends BaseTool {
  constructor(private readonly liveStreamStateService: StreamStateRepository) {
    super();
  }

  get id(): string {
    return 'p1_livestream';
  }

  get name(): string {
    return 'p1_livestream';
  }

  get description(): string {
    return 'List and update live stream presentation metadata, including display names, aliases, and session asset frame references.';
  }

  get shortDescription(): string {
    return 'List and label live streams';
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
      const action = typeof args?.action === 'string' ? args.action : 'view';
      if (action === 'update') {
        return this.updateLiveStream(args, context);
      }

      const state = this.liveStreamStateService.loadStateWithFrames(
        context.agentId,
        context.sessionId
      );
      const streams = Object.values(state ?? {}) as SnapshotEntry[];

      if (streams.length === 0) {
        const result = this.createSuccessResult(
          {
            action: action === 'get' ? 'get' : 'view',
            streams: [],
            visibleStreams: [],
            visibleStreamCount: 0,
            x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
          },
          'ℹ️ No live streams are currently available for this session.'
        );
        result._meta = {
          ...(result._meta ?? {}),
          x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
        };
        return result;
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
        const visible = status === 'running' || frames.length > 0;
        const missingDisplayName = !displayName;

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
          visible,
          missingDisplayName,
        };
      });
      const visibleStreams = serialized.filter(stream => stream.visible);
      const warnings = [buildMissingDisplayNameWarning(serialized)].filter(
        (warning): warning is string => Boolean(warning)
      );

      if (action === 'get') {
        return this.getLiveStream(args, serialized, warnings);
      }

      const lines = serialized.map(stream => {
        const assetSrc = stream.latestFramePath ?? 'N/A';
        const aliasSuffix = stream.alias ? `, alias: ${stream.alias}` : '';
        const displayNameSuffix = stream.displayName ? '' : ', missing display name';
        return `- ${stream.title} (${stream.streamType}${aliasSuffix}, status: ${stream.status}, frames: ${stream.frameCount}${displayNameSuffix}) → ${assetSrc}`;
      });

      const message = [
        `📺 **Visible Live Streams (${visibleStreams.length}/${serialized.length})**`,
        ...lines,
        '',
        'Each entry includes the latest frame path and frame count.',
        `Hint: ${LIVE_STREAM_AGENT_HINT}`,
        ...(warnings.length > 0
          ? ['', 'Warnings:', ...warnings.map(warning => `- ${warning}`)]
          : []),
      ].join('\n');

      const result = this.createSuccessResult(
        {
          action: 'view',
          streams: serialized,
          visibleStreams,
          visibleStreamCount: visibleStreams.length,
          x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
          ...(warnings.length > 0 ? { warnings } : {}),
        },
        message
      );
      result._meta = {
        ...(result._meta ?? {}),
        x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
        ...(warnings.length > 0
          ? {
              x_aglit_ai_warning: warnings[0],
              x_aglit_ai_warnings: warnings,
            }
          : {}),
      };
      return result;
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

    const warnings = displayName
      ? []
      : [
          `Live stream ${streamId} still has no display name. Set display_name with p1_livestream action="update" so the user and future debugging can understand why this resource is open.`,
        ];
    const result = this.createSuccessResult(
      {
        action: 'update',
        success: true,
        stream_id: streamId,
        ...(displayName ? { display_name: displayName } : {}),
        ...(alias ? { alias } : {}),
        x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
        ...(warnings.length > 0 ? { warnings } : {}),
      },
      `Updated live stream ${streamId}${displayName ? ` display name to "${displayName}"` : ''}${alias ? ` alias to "${alias}"` : ''}.`
    );
    result._meta = {
      ...(result._meta ?? {}),
      x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
      ...(warnings.length > 0
        ? {
            x_aglit_ai_warning: warnings[0],
            x_aglit_ai_warnings: warnings,
          }
        : {}),
    };
    return result;
  }

  private getLiveStream(args: any, streams: SerializedStream[], warnings: string[]) {
    const streamId = typeof args?.stream_id === 'string' ? args.stream_id.trim() : '';
    const alias = typeof args?.alias === 'string' ? args.alias.trim() : '';
    if (!streamId && !alias) {
      return this.createErrorResult('stream_id or alias is required.');
    }

    const stream = streams.find(candidate => {
      return (streamId && candidate.streamId === streamId) || (alias && candidate.alias === alias);
    });

    if (!stream) {
      return this.createErrorResult(`Live stream not found: ${streamId || alias}`);
    }

    const result = this.createSuccessResult(
      {
        action: 'get',
        success: true,
        stream,
        x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
        ...(warnings.length > 0 ? { warnings } : {}),
      },
      `Live stream ${stream.displayName || stream.alias || stream.streamId}: ${stream.status}, ${stream.frameCount} frames.`
    );
    result._meta = {
      ...(result._meta ?? {}),
      x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
      ...(warnings.length > 0
        ? {
            x_aglit_ai_warning: warnings[0],
            x_aglit_ai_warnings: warnings,
          }
        : {}),
    };
    return result;
  }
}
