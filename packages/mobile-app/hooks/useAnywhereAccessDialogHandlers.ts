import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import { useAnywhereAccessStore } from '../stores/anywhere-access-store';

type UseAnywhereAccessDialogHandlersProps = {
  anywhereAccess: {
    openedAnywhereAccessDialogRef: MutableRefObject<boolean>;
    allowAnyDeviceForTwoFactorRef: MutableRefObject<boolean>;
    reconnectAttemptRef: MutableRefObject<number>;
    hadValidSessionRef: MutableRefObject<boolean>;
    forceNewChallengeRef: MutableRefObject<boolean>;
  };
  suppressAutoTwoFactorDialogRef: MutableRefObject<boolean>;
  setAgentsError: Dispatch<SetStateAction<string | null>>;
  setChatsError: Dispatch<SetStateAction<string | null>>;
  loadAgents: () => Promise<void> | void;
  loadChats: () => Promise<void> | void;
};

export function useAnywhereAccessDialogHandlers(props: UseAnywhereAccessDialogHandlersProps) {
  const {
    anywhereAccess,
    suppressAutoTwoFactorDialogRef,
    setAgentsError,
    setChatsError,
    loadAgents,
    loadChats,
  } = props;
  const {
    openedAnywhereAccessDialogRef,
    allowAnyDeviceForTwoFactorRef,
    reconnectAttemptRef,
    hadValidSessionRef,
    forceNewChallengeRef,
  } = anywhereAccess;
  const setShowAnywhereAccessDialog = useAnywhereAccessStore(
    state => state.setShowAnywhereAccessDialog
  );
  const setTwoFactorChallenge = useAnywhereAccessStore(state => state.setTwoFactorChallenge);
  const setTwoFactorCode = useAnywhereAccessStore(state => state.setTwoFactorCode);
  const setTwoFactorError = useAnywhereAccessStore(state => state.setTwoFactorError);
  const setDialogBindings = useAnywhereAccessStore(state => state.setDialogBindings);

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

  const handleCloseAnywhereAccessDialogRef = useRef(handleCloseAnywhereAccessDialog);
  const handleRetryAnywhereAccessDialogRef = useRef(handleRetryAnywhereAccessDialog);
  const handleReconnectAnywhereAccessDialogRef = useRef(handleReconnectAnywhereAccessDialog);

  useEffect(() => {
    handleCloseAnywhereAccessDialogRef.current = handleCloseAnywhereAccessDialog;
    handleRetryAnywhereAccessDialogRef.current = handleRetryAnywhereAccessDialog;
    handleReconnectAnywhereAccessDialogRef.current = handleReconnectAnywhereAccessDialog;
  }, [
    handleCloseAnywhereAccessDialog,
    handleReconnectAnywhereAccessDialog,
    handleRetryAnywhereAccessDialog,
  ]);

  const onClose = useCallback(() => {
    handleCloseAnywhereAccessDialogRef.current();
  }, []);

  const onRetry = useCallback(() => {
    handleRetryAnywhereAccessDialogRef.current();
  }, []);

  const onReconnect = useCallback(() => {
    handleReconnectAnywhereAccessDialogRef.current();
  }, []);

  useEffect(() => {
    setDialogBindings({
      onClose,
      onRetry,
      onReconnect,
    });
  }, [onClose, onReconnect, onRetry, setDialogBindings]);
}
