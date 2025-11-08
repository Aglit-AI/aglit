import { useCallback, useEffect, useMemo, useState } from 'react';

import type { RootAgentContextId, SessionMessage } from '@aglit-ai/types';
import { ROOT_AGENT_ID } from '@/components/session-viewer/session-dialog/types';

import type { SessionScreenCard } from '../../../components/ToolActivityPanel';
import { LiveStreamDock } from '../../../components/session-viewer/live-stream/LiveStreamDock';
import { SessionViewerLiveStreamWindow } from '../../../components/session-viewer/live-stream/SessionViewerLiveStreamWindow';
import { mapLiveStreamEntryToScreenCard } from '../../../services/live-stream/presentation';
import { useSessionDialogController } from '../../../components/session-viewer/session-dialog/useSessionDialogController';
import {
  ROOT_AGENT_CONTEXT_IDS,
  resolveRootAgentContext,
} from '../../../utils/rootAgentContext';

type Provider = 'claude' | 'codex';
type CaptureMode = 'browser' | 'terminal' | 'desktop';

const DEFAULT_CONTEXT_BY_MODE: Record<CaptureMode, RootAgentContextId> = {
  browser: ROOT_AGENT_CONTEXT_IDS.toolBuilderBrowser,
  terminal: ROOT_AGENT_CONTEXT_IDS.toolBuilderShell,
  desktop: ROOT_AGENT_CONTEXT_IDS.toolBuilderApp,
};

const DEFAULT_PROVIDER: Provider = 'claude';

const STREAM_PREFERENCES: Record<
  CaptureMode,
  { browser: boolean; desktop: boolean; terminal: boolean }
> = {
  browser: { browser: true, desktop: false, terminal: false },
  terminal: { browser: false, desktop: false, terminal: true },
  desktop: { browser: false, desktop: true, terminal: false },
};

const MODE_COPY: Record<
  CaptureMode,
  {
    sessionLabel: string;
    profileNoun: string;
    instructionsHeading: string;
    instructionsBody: string;
    loadingCopy: string;
    selectStreamCopy: string;
    waitingCopy: string;
    emptyActionsCopy: string;
  }
> = {
  browser: {
    sessionLabel: 'browser',
    profileNoun: 'browser profile',
    instructionsHeading: "We've launched a live browser session using the selected profile.",
    instructionsBody:
      "Drive the workflow exactly as you want the tool to behave—every navigation, click, scroll, and text entry is recorded below. When you're satisfied, click Next to send these steps to the builder.",
    loadingCopy: 'Starting browser session...',
    selectStreamCopy: 'Select a stream to open the live browser.',
    waitingCopy: 'Waiting for a live browser stream to connect.',
    emptyActionsCopy: 'No actions recorded yet. Use the live browser to demonstrate the workflow.',
  },
  terminal: {
    sessionLabel: 'terminal',
    profileNoun: 'container profile',
    instructionsHeading: "We've launched a live terminal session using the selected container.",
    instructionsBody:
      'Type commands exactly as you want the tool to execute them. We capture every command and output so the builder can translate it into a reusable shell tool.',
    loadingCopy: 'Starting terminal session...',
    selectStreamCopy: 'Select a stream to open the live terminal.',
    waitingCopy: 'Waiting for a live terminal stream to connect.',
    emptyActionsCopy:
      'No commands recorded yet. Use the live terminal to run the workflow you want to automate.',
  },
  desktop: {
    sessionLabel: 'desktop',
    profileNoun: 'environment',
    instructionsHeading: "We've launched a live desktop session for this tool.",
    instructionsBody:
      'Demonstrate the workflow in the app window. Mouse movements, clicks, and keystrokes are captured to help the builder recreate the automation.',
    loadingCopy: 'Starting desktop session...',
    selectStreamCopy: 'Select a stream to open the live desktop view.',
    waitingCopy: 'Waiting for a live desktop stream to connect.',
    emptyActionsCopy:
      'No actions recorded yet. Use the live desktop to perform the workflow step-by-step.',
  },
};

const formatRelativeTime = (value: number | Date): string => {
  const date = typeof value === 'number' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const diffMs = Date.now() - date.getTime();
  if (diffMs < 45_000) {
    return 'just now';
  }
  if (diffMs < 3_600_000) {
    const minutes = Math.round(diffMs / 60_000);
    return `${minutes}m ago`;
  }
  if (diffMs < 86_400_000) {
    const hours = Math.round(diffMs / 3_600_000);
    return `${hours}h ago`;
  }
  const days = Math.round(diffMs / 86_400_000);
  return `${days}d ago`;
};

export interface CapturedAction {
  id: string;
  content: string;
  timestamp: Date;
  metadata?: Record<string, unknown>;
  raw: SessionMessage;
}

export interface InteractiveCaptureWorkspaceProps {
  mode: CaptureMode;
  isActive: boolean;
  toolName: string;
  toolDescription: string;
  profileName?: string | null;
  profileId?: string | null;
  onSessionInfoChange?: (info: { sessionId: string; agentId: string }) => void;
  onCapturedActionsChange?: (actions: CapturedAction[]) => void;
  provider?: Provider;
  agentId?: string;
  globalBridgeId?: string;
}

export function InteractiveCaptureWorkspace({
  mode,
  isActive,
  toolName,
  toolDescription,
  profileName,
  profileId,
  onSessionInfoChange,
  onCapturedActionsChange,
  provider = DEFAULT_PROVIDER,
  agentId,
  globalBridgeId,
}: InteractiveCaptureWorkspaceProps) {
  const [activeStreamCard, setActiveStreamCard] = useState<SessionScreenCard | null>(null);
  const copy = MODE_COPY[mode];
  const bridgeId = globalBridgeId ?? 'aglitProvideBrowserCaptureData';

  const initialMessage = useMemo(() => {
    const lines: string[] = [];
    lines.push(
      `We are preparing a manual ${copy.sessionLabel} capture so I can demonstrate the workflow for a tool named "${toolName || 'Unnamed Tool'}".`
    );

    if (toolDescription.trim()) {
      lines.push(`Tool description: ${toolDescription.trim()}`);
    }

    if (profileName || profileId) {
      lines.push(
        `Use the ${copy.profileNoun} ${profileName ? `"${profileName}"` : ''}${
          profileId ? ` (id: ${profileId})` : ''
        } for this session.`
      );
    }

    lines.push(
      'Open a fresh workspace and wait for my manual interactions. Do not automate anything—I will notify you when the capture is complete.'
    );

    return lines.join('\n\n');
  }, [copy.profileNoun, copy.sessionLabel, profileId, profileName, toolDescription, toolName]);

  const contextPayload = useMemo(() => {
    return resolveRootAgentContext(DEFAULT_CONTEXT_BY_MODE[mode], initialMessage);
  }, [mode, initialMessage]);

  const {
    liveStreams,
    currentSession,
    loading,
    errorBanner,
    reconnectSession,
    abortStreaming,
  } = useSessionDialogController({
    isOpen: isActive,
    onClose: () => undefined,
    agentId: agentId ?? ROOT_AGENT_ID,
    provider,
    defaultModel: null,
    initialMessage,
    autoLaunch: true,
    streamPreferencesOverride: STREAM_PREFERENCES[mode],
    allowAgentNavigation: false,
    hideToolEvents: true,
    showInlineLiveStreamDock: false,
    sessionContext: contextPayload.sessionContext,
    examplePhraseTagFilter: contextPayload.examplePhraseTagFilter || undefined,
  });

  const streamCards = useMemo(() => {
    return liveStreams
      .map(mapLiveStreamEntryToScreenCard)
      .filter((card): card is SessionScreenCard => Boolean(card));
  }, [liveStreams]);

  useEffect(() => {
    if (!isActive) {
      setActiveStreamCard(null);
      return;
    }

    if (!activeStreamCard && streamCards.length > 0) {
      setActiveStreamCard(streamCards[0]);
      return;
    }

    if (!activeStreamCard) {
      return;
    }

    const nextCard = streamCards.find(card => {
      const nextId = card.streamId ?? card.id;
      const currentId = activeStreamCard.streamId ?? activeStreamCard.id;
      return nextId && currentId && nextId === currentId;
    });

    if (!nextCard) {
      return;
    }

    if (nextCard.lastUpdatedAt !== activeStreamCard.lastUpdatedAt) {
      setActiveStreamCard(nextCard);
    }
  }, [activeStreamCard, isActive, streamCards]);

  useEffect(() => {
    if (!isActive) {
      return;
    }

    if (currentSession?.id && currentSession.agentId && onSessionInfoChange) {
      onSessionInfoChange({ sessionId: currentSession.id, agentId: currentSession.agentId });
    }
  }, [currentSession, isActive, onSessionInfoChange]);

  const capturedActions = useMemo(() => {
    if (!currentSession?.messages) {
      return [] as CapturedAction[];
    }

    const seen = new Set<string>();
    return currentSession.messages
      .filter(message => {
        if (message.role !== 'user') return false;
        const metadata = (message as unknown as { metadata?: Record<string, unknown> }).metadata;
        return metadata && metadata.source === 'user_interaction';
      })
      .map(message => {
        const metadata = (message as unknown as { metadata?: Record<string, unknown> }).metadata;
        const timestamp =
          message.timestamp instanceof Date
            ? message.timestamp
            : new Date(message.timestamp as unknown as string);
        const id = `${timestamp.getTime()}-${message.content}`;
        if (seen.has(id)) {
          return null;
        }
        seen.add(id);
        return {
          id,
          content: message.content,
          timestamp,
          metadata,
          raw: message,
        } as CapturedAction;
      })
      .filter((action): action is CapturedAction => Boolean(action))
      .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  }, [currentSession?.messages]);

  useEffect(() => {
    if (onCapturedActionsChange) {
      onCapturedActionsChange(capturedActions);
    }
  }, [capturedActions, onCapturedActionsChange]);

  useEffect(() => {
    if (!isActive) {
      abortStreaming().catch(() => undefined);
    }
    return () => {
      abortStreaming().catch(() => undefined);
    };
  }, [abortStreaming, isActive]);

  const handleOpenStream = useCallback((card: SessionScreenCard) => {
    setActiveStreamCard(card);
  }, []);

  const handleCloseStream = useCallback(() => {
    setActiveStreamCard(null);
  }, []);

  const renderCapturedActions = () => {
    if (capturedActions.length === 0) {
      return (
        <div className="rounded-lg border border-white/10 bg-white/5 px-3 py-3 text-sm text-neutral-400">
          {copy.emptyActionsCopy}
        </div>
      );
    }

    return (
      <ol className="space-y-2 text-sm text-neutral-100">
        {capturedActions.map((action, index) => (
          <li key={action.id} className="rounded-lg border border-white/10 bg-white/5 px-3 py-2">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Step {index + 1}</span>
              <span>{action.timestamp.toLocaleTimeString()}</span>
            </div>
            <div className="mt-1 text-neutral-100">{action.content}</div>
          </li>
        ))}
      </ol>
    );
  };

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    (window as any)[bridgeId] = (payload: {
      session?: { sessionId: string; agentId: string };
      actions?: Array<{ id?: string; content: string }>;
    }) => {
      if (payload.session && onSessionInfoChange) {
        onSessionInfoChange(payload.session);
      }

      if (payload.actions && onCapturedActionsChange) {
        const now = Date.now();
        const mapped: CapturedAction[] = payload.actions.map((action, index) => {
          const timestamp = new Date(now + index);
          return {
            id: action.id ?? `${timestamp.getTime()}-${index}`,
            content: action.content,
            timestamp,
            metadata: { source: 'user_interaction' },
            raw: {
              role: 'user',
              content: action.content,
              timestamp,
            } as SessionMessage,
          };
        });
        onCapturedActionsChange(mapped);
      }
    };

    return () => {
      if ((window as any)[bridgeId]) {
        delete (window as any)[bridgeId];
      }
    };
  }, [bridgeId, onCapturedActionsChange, onSessionInfoChange]);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-neutral-300">
        <div className="font-semibold text-neutral-100">How it works</div>
        <p className="mt-1 text-neutral-300">{copy.instructionsHeading}</p>
        <p className="mt-2 text-neutral-300">{copy.instructionsBody}</p>
      </div>

      {errorBanner ? (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
          {errorBanner}{' '}
          <button
            type="button"
            className="ml-2 underline hover:text-white"
            onClick={() => {
              void reconnectSession();
            }}
          >
            Reconnect
          </button>
        </div>
      ) : null}

      <div className="flex flex-col gap-4 lg:flex-row">
        <div className="flex min-h-[360px] flex-1 flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5">
          {activeStreamCard ? (
            <SessionViewerLiveStreamWindow
              stream={activeStreamCard}
          onDismiss={handleCloseStream}
          onMinimize={() => handleCloseStream()}
          onClose={() => handleCloseStream()}
          formatRelativeTime={formatRelativeTime}
        />
          ) : (
            <div className="flex flex-1 items-center justify-center px-4 py-6 text-center text-sm text-neutral-400">
              {loading
                ? copy.loadingCopy
                : streamCards.length > 0
                  ? copy.selectStreamCopy
                  : copy.waitingCopy}
            </div>
          )}
        </div>

        <div className="w-full shrink-0 lg:w-72">
          <div className="rounded-2xl border border-white/10 bg-white/5 px-4 py-4">
            <div className="text-sm font-semibold text-neutral-100">Captured Actions</div>
            <div className="mt-3 space-y-2">{renderCapturedActions()}</div>
          </div>
        </div>
      </div>

      {streamCards.length > 0 ? (
        <LiveStreamDock
          streams={streamCards}
          placement="top"
          onOpenStream={handleOpenStream}
          onMinimizeStream={() => handleCloseStream()}
          onCloseStream={() => handleCloseStream()}
        />
      ) : null}
    </div>
  );
}

export { InteractiveCaptureWorkspace as BrowserCaptureWorkspace };
