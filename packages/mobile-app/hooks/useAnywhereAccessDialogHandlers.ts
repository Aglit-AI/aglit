import { useCallback } from 'react';

export function useAnywhereAccessDialogHandlers(props: any) {
  const {
    setShowAnywhereAccessDialog,
    openedAnywhereAccessDialogRef,
    suppressAutoTwoFactorDialogRef,
    allowAnyDeviceForTwoFactorRef,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    setAgentsError,
    setChatsError,
    loadAgents,
    loadChats,
    reconnectAttemptRef,
    hadValidSessionRef,
    forceNewChallengeRef,
  } = props;

  const handleCloseAnywhereAccessDialog = useCallback(() => {
    suppressAutoTwoFactorDialogRef.current = true;
    setShowAnywhereAccessDialog(false);
    openedAnywhereAccessDialogRef.current = false;
    allowAnyDeviceForTwoFactorRef.current = false;
    setTwoFactorChallenge(null);
    setTwoFactorCode('');
    setTwoFactorError(null);
  }, [
    allowAnyDeviceForTwoFactorRef,
    openedAnywhereAccessDialogRef,
    setShowAnywhereAccessDialog,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    suppressAutoTwoFactorDialogRef,
  ]);

  const handleRetryAnywhereAccessDialog = useCallback(() => {
    suppressAutoTwoFactorDialogRef.current = false;
    setAgentsError(null);
    setChatsError(null);
    setTwoFactorChallenge(null);
    setTwoFactorCode('');
    setTwoFactorError(null);
    setShowAnywhereAccessDialog(false);
    openedAnywhereAccessDialogRef.current = false;
    allowAnyDeviceForTwoFactorRef.current = false;
    loadAgents();
    loadChats();
  }, [
    allowAnyDeviceForTwoFactorRef,
    loadAgents,
    loadChats,
    openedAnywhereAccessDialogRef,
    setAgentsError,
    setChatsError,
    setShowAnywhereAccessDialog,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    suppressAutoTwoFactorDialogRef,
  ]);

  const handleReconnectAnywhereAccessDialog = useCallback(() => {
    suppressAutoTwoFactorDialogRef.current = false;
    reconnectAttemptRef.current = 0;
    hadValidSessionRef.current = false;
    setAgentsError(null);
    setChatsError(null);
    setTwoFactorChallenge(null);
    setTwoFactorCode('');
    setTwoFactorError(null);
    allowAnyDeviceForTwoFactorRef.current = false;
    forceNewChallengeRef.current = true;
    loadAgents();
    loadChats();
  }, [
    allowAnyDeviceForTwoFactorRef,
    forceNewChallengeRef,
    hadValidSessionRef,
    loadAgents,
    loadChats,
    reconnectAttemptRef,
    setAgentsError,
    setChatsError,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    suppressAutoTwoFactorDialogRef,
  ]);

  return {
    handleCloseAnywhereAccessDialog,
    handleRetryAnywhereAccessDialog,
    handleReconnectAnywhereAccessDialog,
  };
}
