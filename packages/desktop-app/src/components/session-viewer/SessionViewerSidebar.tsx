import type { DelegationRecord } from '../../stores/delegationStore';
import type { BuilderHighlight } from '../LiveTestPanel';
import type { SessionScreenCard } from '../ToolActivityPanel';

import { LiveTestPanel } from '../LiveTestPanel';
import { SessionLiveStreamPreview } from './SessionLiveStreamPreview';

interface SessionViewerSidebarProps {
  streams: SessionScreenCard[];
  onOpenLiveStream: (streamId?: string) => void;
  onCloseLiveStream: (streamId?: string) => void;
  shouldShowLiveTestPanel: boolean;
  builderHighlights: BuilderHighlight[];
  builderSyncing: boolean;
  onTestTool?: (toolId: string) => void;
  onTestAgent?: (agentId: string) => void;
  examplePhrases?: string[];
  delegationConnections?: DelegationRecord[];
  currentSessionId?: string | null;
  onNavigateToSession?: (sessionId: string) => void;
  onClose: () => void;
}

export function SessionViewerSidebar({
  streams,
  onOpenLiveStream,
  onCloseLiveStream,
  shouldShowLiveTestPanel,
  builderHighlights,
  builderSyncing,
  onTestTool,
  onTestAgent,
  examplePhrases,
  delegationConnections,
  currentSessionId,
  onNavigateToSession,
  onClose,
}: SessionViewerSidebarProps) {
  return (
    <div className="flex w-full flex-col gap-3 lg:w-1/5 lg:min-w-[calc(1/5*90vw)] lg:max-w-[calc(1/5*90vw)] lg:flex-shrink-0 lg:min-h-0 lg:pl-3 lg:self-stretch lg:h-full">
      <div className="flex flex-col gap-3">
        {streams.length > 0 ? (
          <div className="flex flex-col gap-3 overflow-y-auto pr-1 max-h-[60vh]">
            {streams.map(stream => (
              <SessionLiveStreamPreview
                key={stream.id}
                stream={stream}
                onOpen={onOpenLiveStream}
                onClose={onCloseLiveStream}
              />
            ))}
          </div>
        ) : (
          <div className="flex h-48 items-center justify-center rounded-2xl border border-slate-700 bg-slate-900/80 text-center text-xs text-slate-400">
            Live streams will appear here as the agent captures new activity.
          </div>
        )}
      </div>
      {shouldShowLiveTestPanel ? (
        <div className="flex-shrink-0 rounded-2xl border border-slate-700 bg-slate-900/85 p-2">
          <LiveTestPanel
            highlights={builderHighlights}
            isLoading={builderSyncing}
            onTestTool={onTestTool}
            onTestAgent={onTestAgent}
            fallbackExamplePhrases={examplePhrases}
            delegationConnections={delegationConnections}
            currentSessionId={currentSessionId}
            onNavigateToSession={onNavigateToSession}
            onClose={onClose}
          />
        </div>
      ) : null}
    </div>
  );
}
