import { useCallback, useMemo, useState } from 'react';

import type { AgentConfig } from '@aglit-ai/types';

import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
import { SessionPublishDialog } from './SessionPublishDialog';
import { SessionDialogComposer } from './session-dialog/SessionDialogComposer';
import { SessionDialogConversation } from './session-dialog/SessionDialogConversation';
import { SessionDialogHeader } from './session-dialog/SessionDialogHeader';
import { SessionDialogLiveStreamsPanel } from './session-dialog/SessionDialogLiveStreamsPanel';
import type { SessionDialogProps } from './session-dialog/types';
import { useSessionDialogController } from './session-dialog/useSessionDialogController';

export function SessionDialog(props: SessionDialogProps) {
  const {
    allowSessionActions = true,
    messagePlaceholder,
    isOpen,
    agentId,
  } = props;

  const {
    message,
    setMessage,
    loading,
    agent,
    currentSession,
    examplePhrases,
    streamingOutput,
    errorBanner,
    pendingToolApproval,
    liveStreams,
    hasMessages,
    canSend,
    sessionMessages,
    approvalToolName,
    handleApproveTool,
    handleRejectTool,
    handleSendMessage,
    handleExamplePhraseClick,
    resetAndClose,
  } = useSessionDialogController(props);

  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishAgentConfig, setPublishAgentConfig] = useState<AgentConfig | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const { error: showError } = useToast();

  const placeholder = useMemo(() => {
    if (messagePlaceholder) {
      return messagePlaceholder;
    }
    if (examplePhrases.length > 0) {
      return `Try asking “${examplePhrases[0]}”`;
    }
    return 'Ask a follow-up question…';
  }, [examplePhrases, messagePlaceholder]);

  const handlePublish = useCallback(async () => {
    if (!currentSession?.agentId && !agentId) {
      showError('Unable to load agent details for publishing.');
      return;
    }
    setPublishLoading(true);
    try {
      const config = await api.call<AgentConfig>({
        method: 'GET',
        path: `/agents/${currentSession?.agentId ?? agentId}`,
      });
      setPublishAgentConfig(config);
      setPublishDialogOpen(true);
    } catch (error) {
      console.error('❌ Failed to open publish dialog', error);
      showError('Unable to open publish dialog. Please try again.');
    } finally {
      setPublishLoading(false);
    }
  }, [agentId, currentSession?.agentId, showError]);

  if (!isOpen) {
    return null;
  }

  const showExamplePhrases = !hasMessages && !streamingOutput && examplePhrases.length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur">
      <div className="relative flex h-[90vh] w-[min(1100px,95vw)] flex-col overflow-hidden rounded-3xl border border-slate-700/60 bg-slate-900 shadow-2xl">
        <SessionDialogHeader
          agent={agent}
          agentId={agentId}
          allowSessionActions={allowSessionActions}
          publishLoading={publishLoading}
          onPublish={handlePublish}
          onClose={resetAndClose}
        />

        <div className="grid flex-1 grid-cols-1 gap-0 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <section className="flex flex-col border-b border-slate-800/70 md:border-b-0 md:border-r">
            <SessionDialogConversation
              messages={sessionMessages}
              streamingOutput={streamingOutput}
              examplePhrases={examplePhrases}
              showExamplePhrases={showExamplePhrases}
              onExamplePhraseClick={handleExamplePhraseClick}
              errorBanner={errorBanner}
              pendingToolApproval={pendingToolApproval}
              approvalToolName={approvalToolName}
              onApproveTool={toolId => void handleApproveTool(toolId)}
              onRejectTool={toolId => void handleRejectTool(toolId)}
            />
            <SessionDialogComposer
              message={message}
              onChange={setMessage}
              onSend={() => void handleSendMessage()}
              canSend={canSend}
              loading={loading}
              placeholder={placeholder}
            />
          </section>

          <SessionDialogLiveStreamsPanel liveStreams={liveStreams} />
        </div>
      </div>

      <SessionPublishDialog
        isOpen={publishDialogOpen}
        agent={publishAgentConfig}
        onClose={() => setPublishDialogOpen(false)}
      />
    </div>
  );
}

export default SessionDialog;
export type { SessionDialogProps } from './session-dialog/types';
