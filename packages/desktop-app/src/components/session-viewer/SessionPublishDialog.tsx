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
    handlePublishDialogTabChange,
    isPublishDialogOpen,
    setIsPublishDialogOpen,
    confirmingPublish,
    remotePublicChatEnabled,
    anywhereEnabled,
    anywhereLoading,
    anywhereError,
    anywhereDisplayUrl,
    copiedAnywhereUrl,
    updatingAnywhere,
    handleUpdateAnywhereAccess,
    handleCopyAnywhereUrl,
    handleOpenAnywhereUrl,
    handleRefreshAnywhere,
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
        onTabChange={handlePublishDialogTabChange}
        remotePublicChatEnabled={remotePublicChatEnabled}
        anywhereEnabled={anywhereEnabled}
        anywhereLoading={anywhereLoading}
        anywhereError={anywhereError}
        anywhereDisplayUrl={anywhereDisplayUrl}
        copiedAnywhereUrl={copiedAnywhereUrl}
        updatingAnywhere={updatingAnywhere}
        onToggleAnywhere={handleUpdateAnywhereAccess}
        onCopyAnywhereUrl={handleCopyAnywhereUrl}
        onOpenAnywhereUrl={handleOpenAnywhereUrl}
        onRefreshAnywhere={handleRefreshAnywhere}
      />
    </PublishModal>
  );
}
