import { useRef } from 'react';
import type { MutableRefObject } from 'react';

import type { RemoteTwoFactorChallenge } from '../stores/anywhere-access-store';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';

export type TwoFactorFlow = 'connect' | 'add';

export type AnywhereAccessRuntimeState = {
  showAnywhereAccessDialog: boolean;
  setShowAnywhereAccessDialog: (value: boolean) => void;
  twoFactorChallenge: RemoteTwoFactorChallenge | null;
  setTwoFactorChallenge: (value: RemoteTwoFactorChallenge | null) => void;
  twoFactorCode: string;
  setTwoFactorCode: (value: string) => void;
  twoFactorDeviceLabel: string;
  setTwoFactorDeviceLabel: (value: string) => void;
  twoFactorError: string | null;
  setTwoFactorError: (value: string | null) => void;
  isTwoFactorLoading: boolean;
  setIsTwoFactorLoading: (value: boolean) => void;
  isTwoFactorVerifying: boolean;
  setIsTwoFactorVerifying: (value: boolean) => void;
  openedAnywhereAccessDialogRef: MutableRefObject<boolean>;
  allowAnyDeviceForTwoFactorRef: MutableRefObject<boolean>;
  twoFactorFlowRef: MutableRefObject<TwoFactorFlow>;
  autoTwoFactorRequestedRef: MutableRefObject<boolean>;
  pendingSilentTwoFactorRequestRef: MutableRefObject<boolean>;
  forceNewChallengeRef: MutableRefObject<boolean>;
  authRepairInProgressRef: MutableRefObject<boolean>;
  hadValidSessionRef: MutableRefObject<boolean>;
  reconnectAttemptRef: MutableRefObject<number>;
  reconnectTimeoutRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  handledSessionNotificationsRef: MutableRefObject<Set<string>>;
};

export function useAnywhereAccessRuntimeState(): AnywhereAccessRuntimeState {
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
  const twoFactorFlowRef = useRef<TwoFactorFlow>('connect');
  const autoTwoFactorRequestedRef = useRef(false);
  const pendingSilentTwoFactorRequestRef = useRef(false);
  const forceNewChallengeRef = useRef(false);
  const authRepairInProgressRef = useRef(false);
  const hadValidSessionRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledSessionNotificationsRef = useRef<Set<string>>(new Set());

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
    pendingSilentTwoFactorRequestRef,
    forceNewChallengeRef,
    authRepairInProgressRef,
    hadValidSessionRef,
    reconnectAttemptRef,
    reconnectTimeoutRef,
    handledSessionNotificationsRef,
  };
}
