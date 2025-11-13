import { useMemo } from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';
import type { FileStreamHistoryEntry } from '@aglit-ai/types/dist/live-stream-types';
import { Play, ScreenShare, Sparkles, TerminalSquare, Wrench, X } from 'lucide-react';

import type { StreamInteractionDefinition } from '../types/streamInteractionTypes';
import { getFriendlyName } from '../utils/toolsDisplay';
import { BuilderHighlight } from './LiveTestPanel';

type ScreenStatus =
  | 'running'
  | 'pending'
  | 'done'
  | 'error'
  | 'proposed'
  | 'ended'
  | 'stopped';
type ScreenKind =
  | 'browser'
  | 'desktop'
  | 'app'
  | 'terminal'
  | 'image_annotation'
  | 'file'
  | 'image'
  | 'video'
  | 'builder-tool'
  | 'builder-agent'
  | 'other';

type LiveStreamRecordingAsset = {
  src: string;
  thumbnail?: string | null;
  updatedAt?: number;
  durationMs?: number;
};

type LiveStreamRecordingInfo = {
  current?: LiveStreamRecordingAsset | null;
  history?: LiveStreamRecordingAsset[];
  pending?: boolean;
};

export type SessionScreenMedia =
  | {
      kind: 'image';
      src: string;
      mimeType: string;
      label?: string;
      metadata?: Record<string, any> | null;
    }
  | {
      kind: 'video';
      src: string;
      mimeType: string;
      label?: string;
      metadata?: Record<string, any> | null;
    }
  | {
      kind: 'text';
      text: string;
      label?: string | null;
      format?: 'plain' | 'ansi' | 'markdown';
      metadata?: Record<string, any> | null;
    };

export interface SessionScreenCard {
  id: string;
  title: string;
  subtitle?: string;
  kind: ScreenKind;
  status: ScreenStatus;
  timestamp: Date;
  description?: string | null;
  thumbnail?: SessionScreenMedia;
  media?: SessionScreenMedia;
  rawExecution?: ToolExecutionRecord;
  builderHighlight?: BuilderHighlight;
  streamId?: string;
  sessionId?: string;
  isLive?: boolean;
  lastUpdatedAt?: number;
  interaction?: StreamInteractionDefinition | null;
  recordingPath?: string; // Video recording path for replay
  thumbnailPath?: string; // Thumbnail image path for video replay
  recording?: LiveStreamRecordingInfo | null;
  agentId?: string | null;
  fileHistory?: FileStreamHistoryEntry[];
  url?: string; // Current URL (for browser streams)
}

interface ToolActivityPanelProps {
  screens: SessionScreenCard[];
  activeScreenId: string | null;
  onSelectScreen: (id: string) => void;
  onClearActive: () => void;
}

const statusToBadgeClasses: Record<ScreenStatus, string> = {
  running: 'bg-blue-500/15 text-blue-200 border border-blue-500/30',
  pending: 'bg-amber-500/15 text-amber-200 border border-amber-500/30',
  done: 'bg-emerald-500/15 text-emerald-200 border border-emerald-500/30',
  error: 'bg-rose-500/15 text-rose-200 border border-rose-500/30',
  proposed: 'bg-purple-500/15 text-purple-200 border border-purple-500/30',
  ended: 'bg-slate-500/15 text-slate-200 border border-slate-500/30',
  stopped: 'bg-slate-500/15 text-slate-200 border border-slate-500/30',
};

const kindToIcon: Record<
  ScreenKind,
  React.ComponentType<{ className?: string; size?: string | number }>
> = {
  browser: ScreenShare,
  desktop: ScreenShare,
  app: ScreenShare,
  terminal: TerminalSquare,
  image_annotation: Sparkles,
  file: Play,
  image: Play,
  video: Play,
  'builder-tool': Wrench,
  'builder-agent': Sparkles,
  other: Wrench,
};

const formatRelativeTime = (timestamp: Date): string => {
  const diffMs = Date.now() - timestamp.getTime();
  if (Number.isNaN(diffMs)) {
    return '';
  }
  const seconds = Math.max(Math.floor(diffMs / 1000), 0);
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
};

const formatStatusLabel = (status: ScreenStatus): string => {
  switch (status) {
    case 'running':
      return 'In Progress';
    case 'pending':
      return 'Pending';
    case 'done':
      return 'Completed';
    case 'error':
      return 'Error';
    case 'proposed':
      return 'Proposed';
    default:
      return status;
  }
};

const truncate = (value: string | null | undefined, max = 140): string | null => {
  if (!value) {
    return null;
  }
  if (value.length <= max) {
    return value;
  }
  return `${value.slice(0, max)}…`;
};

export function normalizeExecutionToScreen(
  execution: ToolExecutionRecord,
  options: {
    status: ScreenStatus;
    kind: ScreenKind;
    timestamp: Date;
    description?: string | null;
    thumbnail?: SessionScreenMedia;
    media?: SessionScreenMedia;
  }
): SessionScreenCard {
  const rawName = execution.toolName || execution.metadata?.resolvedToolId || 'Tool Execution';
  const friendlyName = getFriendlyName(rawName);

  return {
    id:
      execution.id ||
      `${execution.toolName || execution.metadata?.resolvedToolId || 'tool'}-${options.timestamp.getTime()}`,
    title: friendlyName,
    subtitle: execution.toolName ?? execution.metadata?.resolvedToolId ?? undefined,
    kind: options.kind,
    status: options.status,
    timestamp: options.timestamp,
    description: options.description,
    thumbnail: options.thumbnail,
    media: options.media ?? options.thumbnail,
    rawExecution: execution,
  };
}

export function ToolActivityPanel({
  screens,
  activeScreenId,
  onSelectScreen,
  onClearActive,
}: ToolActivityPanelProps) {
  const activeScreen = useMemo(
    () => (activeScreenId ? (screens.find(screen => screen.id === activeScreenId) ?? null) : null),
    [screens, activeScreenId]
  );

  return (
    <div className="flex h-full flex-col gap-3 rounded-2xl border border-slate-700 bg-slate-900/90 p-4 shadow-xl">
      <div className="relative">
        <div className="pr-6">
          <h3 className="text-sm font-semibold text-slate-100 uppercase tracking-wide">Streams</h3>
          <p className="text-xs text-slate-400">
            Watch live browser, terminal, and builder streams as they run.
          </p>
        </div>
        <button
          type="button"
          onClick={onClearActive}
          className="absolute top-0 right-0 rounded-full border border-slate-700 bg-slate-800/70 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          aria-label="Close active preview"
          disabled={!activeScreen}
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto pr-1 scrollbar-thin scrollbar-track-transparent scrollbar-thumb-slate-700/40 flex flex-col gap-3">
        {screens.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-700/70 bg-slate-900/80 p-4 text-center text-xs text-slate-500">
            Live streams will appear here once browser, terminal, or builder activity starts.
          </div>
        ) : (
          screens.map(screen => {
            const Icon = kindToIcon[screen.kind] ?? Wrench;
            const badgeClasses = statusToBadgeClasses[screen.status] ?? statusToBadgeClasses.done;
            const description = truncate(screen.description, 120);
            const isActive = activeScreenId === screen.id;

            return (
              <button
                type="button"
                key={screen.id}
                onClick={() => onSelectScreen(screen.id)}
                className={`group flex flex-col gap-2 rounded-xl border border-slate-700/60 bg-slate-900/70 p-3 text-left transition ${
                  isActive ? 'ring-2 ring-blue-500/40 ring-offset-0' : 'hover:border-slate-600/70'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className="relative flex-shrink-0">
                    {screen.thumbnail?.kind === 'image' ? (
                      <img
                        src={screen.thumbnail.src}
                        alt={screen.thumbnail.label ?? screen.title}
                        className="h-14 w-20 rounded-lg border border-slate-700/60 object-cover"
                      />
                    ) : screen.thumbnail?.kind === 'video' || screen.media?.kind === 'video' ? (
                      <div className="relative flex h-14 w-20 items-center justify-center rounded-lg border border-slate-700/60 bg-slate-800/70">
                        <Play size={18} className="text-slate-200" />
                        <span className="absolute bottom-1 left-1 rounded border border-slate-700 bg-slate-900/80 px-1 text-[10px] uppercase text-slate-400">
                          Video
                        </span>
                      </div>
                    ) : screen.thumbnail?.kind === 'text' || screen.media?.kind === 'text' ? (
                      <div className="flex h-14 w-20 items-center justify-center rounded-lg border border-slate-700/60 bg-slate-800/70 px-2 text-[10px] text-slate-300">
                        <pre className="max-h-full w-full overflow-hidden text-left leading-tight">
                          <code>
                            {(screen.thumbnail?.kind === 'text'
                              ? screen.thumbnail.text
                              : screen.media?.kind === 'text'
                                ? screen.media.text
                                : ''
                            )
                              .split('\n')
                              .slice(-3)
                              .join('\n')}
                          </code>
                        </pre>
                      </div>
                    ) : (
                      <div className="flex h-14 w-20 items-center justify-center rounded-lg border border-slate-700/60 bg-slate-800/70">
                        <Icon className="text-slate-300" size={18} />
                      </div>
                    )}
                    <span
                      className={`absolute -bottom-1 -right-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badgeClasses}`}
                    >
                      {formatStatusLabel(screen.status)}
                    </span>
                  </div>
                  <div className="flex flex-1 flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1 text-xs uppercase tracking-wide text-slate-500">
                          <Icon className="text-slate-400" size={11} />
                          <span>{screen.kind.replace('-', ' ')}</span>
                        </div>
                        <h4 className="text-sm font-semibold text-slate-100 leading-tight">
                          {screen.title}
                        </h4>
                      </div>
                      <span className="text-[11px] text-slate-400 whitespace-nowrap">
                        {formatRelativeTime(screen.timestamp)}
                      </span>
                    </div>
                    {description ? (
                      <p className="text-xs text-slate-400 leading-relaxed">{description}</p>
                    ) : null}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {activeScreen ? (
        <div className="mt-2 overflow-hidden rounded-xl border border-slate-700 bg-slate-900/80">
          <div className="flex items-center justify-between border-b border-slate-700/70 px-3 py-2">
            <div>
              <p className="text-xs uppercase tracking-wide text-slate-400">Live Preview</p>
              <p className="text-sm font-semibold text-slate-100">{activeScreen.title}</p>
            </div>
            <button
              type="button"
              onClick={onClearActive}
              className="rounded-md border border-slate-700/70 bg-slate-800/70 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              Close
            </button>
          </div>
          <div className="max-h-[320px] overflow-auto bg-slate-950/60 px-3 py-4">
            {activeScreen.media?.kind === 'video' ? (
              <video
                controls
                className="w-full rounded-lg border border-slate-700/70 bg-black"
                preload="metadata"
              >
                <source src={activeScreen.media.src} type={activeScreen.media.mimeType} />
                Your browser does not support video playback.
              </video>
            ) : activeScreen.media?.kind === 'image' ? (
              <img
                src={activeScreen.media.src}
                alt={activeScreen.media.label ?? activeScreen.title}
                className="w-full rounded-lg border border-slate-700/70"
              />
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700/70 bg-slate-900/60 p-6 text-center text-sm text-slate-400">
                <Wrench size={18} className="text-slate-500" />
                <span>No media preview available for this entry.</span>
              </div>
            )}
            {activeScreen.description ? (
              <p className="mt-3 text-xs text-slate-300 leading-relaxed">
                {activeScreen.description}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
