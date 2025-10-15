import { useEffect } from 'react';

import type { AgentConfig } from '@aglit-ai/types';

import { PublishModal } from '../../pages/agent/components/shared/PublishModal';
import { PublishConfiguratorDialog } from '../../pages/agent/components/shared/PublishConfiguratorDialog';
import { useRemoteChatPublish } from '../../hooks/useRemoteChatPublish';

interface SessionPublishDialogProps {
  isOpen: boolean;
  agent: AgentConfig | null;
  onClose: () => void;
}

export function SessionPublishDialog({ isOpen, agent, onClose }: SessionPublishDialogProps) {
  const publishState = useRemoteChatPublish({ agent });

  useEffect(() => {
    if (isOpen && agent) {
      publishState.handlePublish();
    } else {
      publishState.setIsPublishDialogOpen(false);
    }
  }, [agent, isOpen, publishState]);

  if (!agent) {
    return null;
  }

  const handleClose = () => {
    publishState.handleClosePublishDialog();
    onClose();
  };

  return (
    <PublishModal
      isOpen={publishState.isPublishDialogOpen}
      onClose={handleClose}
      onConfirm={publishState.handleConfirmPublish}
      confirming={publishState.confirmingPublish}
      status={publishState.domainStatus}
      statusMessage={publishState.statusMessage}
      progress={publishState.progress}
      errorMessage={publishState.publishError}
      agentName={agent.name?.trim() ?? null}
      isPublished={publishState.isPublished}
      publicChatUrl={publishState.publicChatUrl}
      onCopyUrl={publishState.handleCopyUrl}
      onOpenUrl={publishState.handleOpenUrl}
      copiedUrl={publishState.copiedUrl}
    >
      <PublishConfiguratorDialog
        isPublished={publishState.isPublished}
        domainStatus={publishState.domainStatus}
        statusMessage={publishState.statusMessage}
        progress={publishState.progress}
        subscriptionTier={publishState.subscriptionTier}
        publicChatUrl={publishState.publicChatUrl}
        onCopyUrl={publishState.handleCopyUrl}
        onOpenUrl={publishState.handleOpenUrl}
        copiedUrl={publishState.copiedUrl}
        generatingApiKey={publishState.generatingApiKey}
        generatedApiKey={publishState.generatedApiKey}
        copiedGeneratedKey={publishState.copiedGeneratedKey}
        generateError={publishState.generateError}
        onGenerateApiKey={publishState.handleGenerateApiKey}
        onCopyGeneratedKey={publishState.handleCopyGeneratedKey}
        chatPreferences={publishState.chatPreferences}
        requireApiKey={publishState.requireApiKey}
        onTogglePreference={publishState.handlePreferenceToggle}
        isPreferenceDisabled={publishState.isPreferenceDisabled}
        publishError={publishState.publishError}
        chatConfigError={publishState.chatConfigError}
        activeTab={publishState.publishDialogTab}
        onTabChange={publishState.setPublishDialogTab}
      />
    </PublishModal>
  );
}
