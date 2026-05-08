import { useRef } from 'react';

import { useAnywhereAccessStore } from '../stores/anywhere-access-store';

export function useAnywhereAccessRuntimeState() {
  const showAnywhereAccessDialog = useAnywhereAccessStore(state => state.showAnywhereAccessDialog);
  const setShowAnywhereAccessDialog = useAnywhereAccessStore(
    state => state.setShowAnywhereAccessDialog
  );
  const twoFactorChallenge = useAnywhereAccessStore(state => state.twoFactorChallenge);
  const setTwoFactorChallenge = useAnywhereAccessStore(state => state.setTwoFactorChallenge);
  const twoFactorCode = useAnywhereAccessStore(state => state.twoFactorCode);
  const setTwoFactorCode = useAnywhereAccessStore(state => state.setTwoFactorCode);
  const twoFactorDeviceLabel = useAnywhereAccessStore(state => state.twoFactorDeviceLabel);
  const setTwoFactorDeviceLabel = useAnywhereAccessStore(state => state.setTwoFactorDeviceLabel);
  const twoFactorError = useAnywhereAccessStore(state => state.twoFactorError);
  const setTwoFactorError = useAnywhereAccessStore(state => state.setTwoFactorError);
  const isTwoFactorLoading = useAnywhereAccessStore(state => state.isTwoFactorLoading);
  const setIsTwoFactorLoading = useAnywhereAccessStore(state => state.setIsTwoFactorLoading);
  const isTwoFactorVerifying = useAnywhereAccessStore(state => state.isTwoFactorVerifying);
  const setIsTwoFactorVerifying = useAnywhereAccessStore(state => state.setIsTwoFactorVerifying);
  const openedAnywhereAccessDialogRef = useRef(false);
  const allowAnyDeviceForTwoFactorRef = useRef(false);
  const twoFactorFlowRef = useRef('connect');
  const autoTwoFactorRequestedRef = useRef(false);
  const forceNewChallengeRef = useRef(false);
  const authRepairInProgressRef = useRef(false);
  const hadValidSessionRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimeoutRef = useRef(null);
  const handledSessionNotificationsRef = useRef(new Set());
  return {
    showAnywhereAccessDialog,
    setShowAnywhereAccessDialog,
    twoFactorChallenge,
    setTwoFactorChallenge,
    twoFactorCode,
    setTwoFactorCode,
    twoFactorDeviceLabel,
    setTwoFactorDeviceLabel,
    twoFactorError,
    setTwoFactorError,
    isTwoFactorLoading,
    setIsTwoFactorLoading,
    isTwoFactorVerifying,
    setIsTwoFactorVerifying,
    openedAnywhereAccessDialogRef,
    allowAnyDeviceForTwoFactorRef,
    twoFactorFlowRef,
    autoTwoFactorRequestedRef,
    forceNewChallengeRef,
    authRepairInProgressRef,
    hadValidSessionRef,
    reconnectAttemptRef,
    reconnectTimeoutRef,
    handledSessionNotificationsRef,
  };
}
