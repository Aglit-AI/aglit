import { useEffect } from 'react';

import type { AgentConfig } from '@aglit-ai/types';

import { useRemoteChatPublish } from '../../hooks/useRemoteChatPublish';
import { PublishConfiguratorDialog } from '../../pages/agent/components/shared/PublishConfiguratorDialog';
import { PublishModal } from '../../pages/agent/components/shared/PublishModal';

// Tabs removed - now only showing Remote Chat configuration directly without tabs

interface SessionPublishDialogProps {
  isOpen: boolean;
  agent: AgentConfig | null;
  onClose: () => void;
}

export function SessionPublishDialog({ isOpen, agent, onClose }: SessionPublishDialogProps) {
  const {
    subscriptionTier,
    isPublished,
    domainStatus,
    statusMessage,
    progress,
    publishError,
    publicChatUrl,
    handlePublish,
    handleConfirmPublish,
    handleClosePublishDialog,
    handleCopyUrl,
    handleOpenUrl,
    copiedUrl,
    handleUnpublish,
    generatingApiKey,
    generatedApiKey,
    copiedGeneratedKey,
    generateError,
    handleGenerateApiKey,
    handleCopyGeneratedKey,
    chatPreferences,
    requireApiKey,
    handlePreferenceToggle,
    isPreferenceDisabled,
    chatConfigError,
    isPublishDialogOpen,
    setIsPublishDialogOpen,
    confirmingPublish,
  } = useRemoteChatPublish({ agent });

  useEffect(() => {
    if (isOpen && agent) {
      handlePublish();
    } else {
      setIsPublishDialogOpen(false);
    }
  }, [agent, handlePublish, isOpen, setIsPublishDialogOpen]);

  if (!agent) {
    return null;
  }

  const handleClose = () => {
    handleClosePublishDialog();
    onClose();
  };

  return (
    <PublishModal
      isOpen={isPublishDialogOpen}
      onClose={handleClose}
      onConfirm={handleConfirmPublish}
      confirming={confirmingPublish}
      status={domainStatus}
      statusMessage={statusMessage}
      progress={progress}
      errorMessage={publishError}
      agentName={agent.name?.trim() ?? null}
      isPublished={isPublished}
      publicChatUrl={publicChatUrl}
      onCopyUrl={handleCopyUrl}
      onOpenUrl={handleOpenUrl}
      copiedUrl={copiedUrl}
      onUnpublish={handleUnpublish}
    >
      <PublishConfiguratorDialog
        isPublished={isPublished}
        subscriptionTier={subscriptionTier}
        generatingApiKey={generatingApiKey}
        generatedApiKey={generatedApiKey}
        copiedGeneratedKey={copiedGeneratedKey}
        generateError={generateError}
        onGenerateApiKey={handleGenerateApiKey}
        onCopyGeneratedKey={handleCopyGeneratedKey}
        chatPreferences={chatPreferences}
        requireApiKey={requireApiKey}
        onTogglePreference={handlePreferenceToggle}
        isPreferenceDisabled={isPreferenceDisabled}
        chatConfigError={chatConfigError}
      />
    </PublishModal>
  );
}
