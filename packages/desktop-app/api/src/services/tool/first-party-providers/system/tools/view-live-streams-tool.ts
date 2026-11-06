import { StreamStateRepository } from '../../../../../runtime/desktop-streams';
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
  employeeId?: string;
  status?: 'running' | 'ended' | 'error';
  frames?: StreamFrame[];
  updatedAt?: number;
  timestamp?: number;
  createdAt?: number;
};

type UpsertLiveStreamArgs = {
  stream_id?: unknown;
  display_name?: unknown;
  alias?: unknown;
  app_id?: unknown;
  app_name?: unknown;
  window_id?: unknown;
  window_name?: unknown;
  stream_type?: unknown;
  status?: unknown;
  tab_id?: unknown;
  tab_name?: unknown;
  url?: unknown;
  tab_url?: unknown;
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
  'Use p1_livestream action="view" frequently while debugging stream/session issues. When talking to the user, refer to streams by displayName or alias when available; if a stream lacks a display name, call p1_livestream action="update" with stream_id and display_name to label why that resource is open. Before claiming stream, UI, mobile, or runtime repair work is complete, validate the actual user-visible behavior, capture/read a screenshot, live frame, video, or artifact, and include the proof-producing toolExecutionId or artifact path in the native assistant response. If validation/proof is blocked, report the blocker instead of claiming success. For Windows/Iris stream repair, do not start repeated deploys, recovery loops, or Chrome reloads. Success is gated on one Aglit AI.exe running as User in interactive sessionId 1, ports 49117/49118/49119 all owned by that process, no temporary recovery task left behind, public console.aglit.ai health 200 with the expected deviceId and runtime.home C:\\Users\\User, real Chrome proof with no infinite reload and a nonblank stream stage, real WebRTC input proof for click/double-click/copy shortcuts, and an Iris accountant workflow smoke with real assistant/tool progress. If any gate fails, stop and report the failing gate plus the next smallest safe command.';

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

const normalizeAgentScopedFramePath = (
  framePath: string | null,
  employeeId: string,
  sessionId: string
): string | null => {
  if (!framePath) {
    return null;
  }

  const legacyPrefix = `/session-assets/sessions/${encodeURIComponent(sessionId)}/`;
  if (!framePath.startsWith(legacyPrefix)) {
    return framePath;
  }

  return `/session-assets/${encodeURIComponent(employeeId)}/${encodeURIComponent(
    sessionId
  )}/${framePath.slice(legacyPrefix.length)}`;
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
    if (!context?.employeeId || !context?.sessionId) {
      return this.createErrorResult(
        'Cannot list live streams without an active agent and session context.'
      );
    }

    try {
      const action = typeof args?.action === 'string' ? args.action : 'view';
      if (action === 'create' || action === 'upsert') {
        return this.upsertLiveStream(args, context, action);
      }
      if (action === 'update') {
        return this.updateLiveStream(args, context);
      }

      const state = this.liveStreamStateService.loadStateWithFrames(
        context.employeeId,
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
        const latestFramePath = normalizeAgentScopedFramePath(
          lastFrame?.path ?? null,
          context.employeeId!,
          context.sessionId!
        );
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
      context.employeeId!,
      context.sessionId!
    );
    const existing = state?.[streamId] as SnapshotEntry | undefined;
    if (!existing) {
      return this.createErrorResult(`Live stream not found: ${streamId}`);
    }

    this.liveStreamStateService.persistLiveStreamSnapshot(
      context.employeeId!,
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
        employeeId: context.employeeId!,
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

  private upsertLiveStream(
    args: UpsertLiveStreamArgs,
    context: ToolExecutionContext,
    action: 'create' | 'upsert'
  ) {
    const streamId =
      typeof args?.stream_id === 'string' && args.stream_id.trim() ? args.stream_id.trim() : '';
    if (!streamId) {
      return this.createErrorResult('stream_id is required.');
    }

    const streamType =
      typeof args?.stream_type === 'string' && args.stream_type.trim()
        ? args.stream_type.trim()
        : 'proof';
    const appId =
      typeof args?.app_id === 'string' && args.app_id.trim() ? args.app_id.trim() : streamType;
    const appName =
      typeof args?.app_name === 'string' && args.app_name.trim()
        ? args.app_name.trim()
        : typeof args?.display_name === 'string' && args.display_name.trim()
          ? args.display_name.trim()
          : 'Live Stream';
    const windowId =
      typeof args?.window_id === 'string' && args.window_id.trim()
        ? args.window_id.trim()
        : streamId;
    const displayName =
      typeof args?.display_name === 'string' && args.display_name.trim()
        ? args.display_name.trim()
        : undefined;
    const windowName =
      typeof args?.window_name === 'string' && args.window_name.trim()
        ? args.window_name.trim()
        : displayName || streamId;

    const alias =
      typeof args?.alias === 'string' && args.alias.trim() ? args.alias.trim() : undefined;
    const status =
      args?.status === 'ended' || args?.status === 'error' || args?.status === 'running'
        ? args.status
        : 'running';
    const now = Date.now();

    const state = this.liveStreamStateService.loadStateWithFrames(
      context.employeeId!,
      context.sessionId!
    );
    const existing = (state?.[streamId] as SnapshotEntry | undefined) ?? null;
    const existingFrames = Array.isArray(existing?.frames) ? existing.frames : [];
    this.liveStreamStateService.persistLiveStreamSnapshot(
      context.employeeId!,
      context.sessionId!,
      streamId,
      {
        ...(existing as any),
        streamId,
        ...(displayName ? { displayName } : {}),
        ...(alias ? { alias } : {}),
        appId,
        appName,
        windowId,
        windowName,
        ...(typeof args?.tab_id === 'string' && args.tab_id.trim()
          ? { tabId: args.tab_id.trim() }
          : {}),
        ...(typeof args?.tab_name === 'string' && args.tab_name.trim()
          ? { tabName: args.tab_name.trim() }
          : {}),
        ...(typeof args?.url === 'string' && args.url.trim() ? { url: args.url.trim() } : {}),
        ...(typeof args?.tab_url === 'string' && args.tab_url.trim()
          ? { tabUrl: args.tab_url.trim() }
          : {}),
        sessionId: context.sessionId!,
        employeeId: context.employeeId!,
        status,
        type: streamType,
        timestamp: now,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        frames: existingFrames,
      } as any
    );

    const result = this.createSuccessResult(
      {
        action,
        success: true,
        stream_id: streamId,
        ...(displayName ? { display_name: displayName } : {}),
        ...(alias ? { alias } : {}),
        status,
        x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
      },
      `${action === 'create' ? 'Created' : 'Upserted'} live stream ${displayName || alias || streamId}.`
    );
    result._meta = {
      ...(result._meta ?? {}),
      x_aglit_ai_hint: LIVE_STREAM_AGENT_HINT,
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
