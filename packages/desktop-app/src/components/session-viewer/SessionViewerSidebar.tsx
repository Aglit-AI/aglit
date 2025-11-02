import type { AgentConfig } from '@aglit-ai/types';

import type { DelegationRecord } from '../../stores/delegationStore';
import type { MCPTool } from '../../types/toolTypes';
import type { BuilderHighlight } from '../LiveTestPanel';
import type { SessionScreenCard } from '../ToolActivityPanel';

import { LiveTestPanel } from '../LiveTestPanel';
import { SessionLiveStreamPreview } from './live-stream/SessionLiveStreamPreview';

interface SessionViewerSidebarProps {
  streams: SessionScreenCard[];
  onOpenLiveStream: (streamId?: string) => void;
  onCloseLiveStream: (streamId?: string) => void;
  shouldShowLiveTestPanel: boolean;
  builderHighlights: BuilderHighlight[];
  builderSyncing: boolean;
  onTestTool?: (tool: MCPTool) => void;
  onTestAgent?: (agent: AgentConfig, initialMessage?: string) => void;
  examplePhrases?: string[];
  delegationConnections?: {
    parent: DelegationRecord | null;
    children: DelegationRecord[];
  };
  currentSessionId?: string | null;
  onNavigateToSession?: (sessionId: string, agentId?: string) => void;
  onClose: () => void;
  isVisible?: boolean;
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
  isVisible = true,
}: SessionViewerSidebarProps) {
  if (!isVisible) {
    return null;
  }

  return (
    <div className="flex w-full flex-col gap-3 lg:w-1/5 lg:min-w-[calc(1/5*90vw)] lg:max-w-[calc(1/5*90vw)] lg:flex-shrink-0 lg:min-h-0 lg:pl-3 lg:self-stretch lg:h-full">
      {streams.length > 0 ? (
        <div className="flex flex-col gap-3 overflow-y-auto pr-1 max-h-[60vh]">
          {streams.map(stream => {
            const previewSessionId = stream.sessionId ?? currentSessionId ?? '';
            const previewStreamId = stream.streamId ?? stream.id;
            if (!previewSessionId || !previewStreamId) {
              return null;
            }
            return (
              <SessionLiveStreamPreview
                key={stream.id}
                sessionId={previewSessionId}
                streamId={previewStreamId}
                initialCard={stream}
                onOpen={onOpenLiveStream}
                onClose={onCloseLiveStream}
              />
            );
          })}
        </div>
      ) : null}
      {shouldShowLiveTestPanel ? (
        <div className="flex-shrink-0 rounded-2xl border border-[#2b3038] bg-[#1c1f24] p-2">
          <LiveTestPanel
            highlights={builderHighlights}
            isLoading={builderSyncing}
            onTestTool={onTestTool}
            onTestAgent={onTestAgent}
            fallbackExamplePhrases={examplePhrases}
            delegationConnections={delegationConnections}
            currentSessionId={currentSessionId ?? undefined}
            onNavigateToSession={onNavigateToSession}
            onClose={onClose}
          />
        </div>
      ) : null}
    </div>
  );
}
