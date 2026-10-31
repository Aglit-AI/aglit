import { memo, useEffect } from 'react';

import { useRemoteChatPublish } from '../../hooks/useRemoteChatPublish';
import { PublishConfiguratorDialog } from '../../pages/agent/components/shared/PublishConfiguratorDialog';
import { PublishModal } from '../../pages/agent/components/shared/PublishModal';
import type { ApiAgent } from '../../types/api';

// Tabs removed - now only showing Remote Chat configuration directly without tabs

interface ChatPublishDialogProps {
  isOpen: boolean;
  agent: ApiAgent | null;
  onClose: () => void;
}

export const ChatPublishDialog = memo(function ChatPublishDialog({
  isOpen,
  agent,
  onClose,
}: ChatPublishDialogProps) {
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
    authMode,
    allowedEmailPatterns,
    updatingEmailPatterns,
    updateAllowedEmailPatterns,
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
        authMode={authMode}
        allowedEmailPatterns={allowedEmailPatterns}
        updatingEmailPatterns={updatingEmailPatterns}
        onUpdateEmailPatterns={updateAllowedEmailPatterns}
        onTogglePreference={handlePreferenceToggle}
        isPreferenceDisabled={isPreferenceDisabled}
        chatConfigError={chatConfigError}
      />
    </PublishModal>
  );
});
