import { useEffect } from 'react';

import { useMobileMainSectionStore } from '../stores/mobile-main-section-store';
import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';

export function useMobileChatLandingPickerEffects(props: any) {
  const {
    hasLoadedChatLandingWorkspacePreferenceRef,
    chatLandingAglitOptions,
    selectedChatLandingAglitId,
    preferredChatLandingAglitId,
    hasUserSelectedChatLandingAglitRef,
    setSelectedChatLandingAglitId,
    setSelectedHomeScopeValue,
    buildHomeScopeValueForChatLandingAglit,
    hasSession,
    hasActiveChatLandingPersonalizationRun,
    chatLandingPersonalizationWasRunningRef,
    loadChatLandingFeed,
    selectedChatLandingAgentId,
    selectedChatLandingAglit,
  } = props;
  const selectedMainSection = useMobileMainSectionStore(state => state.selectedMainSection);
  const setShowChatLandingAglitPicker = useChatLandingPickerStateStore(
    state => state.setShowChatLandingAglitPicker
  );
  const setChatLandingPickerTab = useChatLandingPickerStateStore(
    state => state.setChatLandingPickerTab
  );

  useEffect(() => {
    if (!hasLoadedChatLandingWorkspacePreferenceRef.current) {
      return;
    }
    const hasSelectedOption = chatLandingAglitOptions.some(
      (option: any) => option.id === selectedChatLandingAglitId
    );
    const preferredOption =
      chatLandingAglitOptions.find((option: any) => option.id === preferredChatLandingAglitId) ??
      null;
    const shouldAdoptPreferredWorkspace =
      Boolean(preferredOption) &&
      preferredOption.id !== selectedChatLandingAglitId &&
      (!hasUserSelectedChatLandingAglitRef.current ||
        !selectedChatLandingAglitId ||
        selectedChatLandingAglitId === DEFAULT_CHAT_LANDING_AGLIT_ID) &&
      (!hasSelectedOption ||
        !selectedChatLandingAglitId ||
        selectedChatLandingAglitId === DEFAULT_CHAT_LANDING_AGLIT_ID);
    if (!hasSelectedOption || shouldAdoptPreferredWorkspace) {
      hasUserSelectedChatLandingAglitRef.current = false;
      setSelectedChatLandingAglitId(preferredChatLandingAglitId);
      if (preferredOption) {
        setSelectedHomeScopeValue(buildHomeScopeValueForChatLandingAglit(preferredOption));
      }
    }
  }, [
    buildHomeScopeValueForChatLandingAglit,
    chatLandingAglitOptions,
    hasLoadedChatLandingWorkspacePreferenceRef,
    hasUserSelectedChatLandingAglitRef,
    preferredChatLandingAglitId,
    selectedChatLandingAglitId,
    setSelectedChatLandingAglitId,
    setSelectedHomeScopeValue,
  ]);

  useEffect(() => {
    if (!hasSession || !hasActiveChatLandingPersonalizationRun) {
      if (chatLandingPersonalizationWasRunningRef.current) {
        chatLandingPersonalizationWasRunningRef.current = false;
        void loadChatLandingFeed(
          selectedChatLandingAgentId,
          selectedChatLandingAglit.kind === 'reference' ? selectedChatLandingAglit.id : null
        );
      }
      return;
    }
    chatLandingPersonalizationWasRunningRef.current = true;
    const interval = setInterval(() => {
      void loadChatLandingFeed(
        selectedChatLandingAgentId,
        selectedChatLandingAglit.kind === 'reference' ? selectedChatLandingAglit.id : null
      );
    }, 12000);
    return () => clearInterval(interval);
  }, [
    chatLandingPersonalizationWasRunningRef,
    hasActiveChatLandingPersonalizationRun,
    hasSession,
    loadChatLandingFeed,
    selectedChatLandingAgentId,
    selectedChatLandingAglit.id,
    selectedChatLandingAglit.kind,
  ]);

  useEffect(() => {
    if (selectedMainSection === 'chat') {
      return;
    }
    setShowChatLandingAglitPicker(false);
    setChatLandingPickerTab('computers');
  }, [selectedMainSection, setChatLandingPickerTab, setShowChatLandingAglitPicker]);
}
