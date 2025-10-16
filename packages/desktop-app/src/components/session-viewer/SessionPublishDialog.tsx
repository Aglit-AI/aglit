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
    publishDialogTab,
    setPublishDialogTab,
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
    >
      <PublishConfiguratorDialog
        isPublished={isPublished}
        domainStatus={domainStatus}
        statusMessage={statusMessage}
        progress={progress}
        subscriptionTier={subscriptionTier}
        publicChatUrl={publicChatUrl}
        onCopyUrl={handleCopyUrl}
        onOpenUrl={handleOpenUrl}
        copiedUrl={copiedUrl}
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
        publishError={publishError}
        chatConfigError={chatConfigError}
        activeTab={publishDialogTab}
        onTabChange={setPublishDialogTab}
      />
    </PublishModal>
  );
}
