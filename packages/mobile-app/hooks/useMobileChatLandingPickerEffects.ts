import { useEffect } from 'react';

import { useMobileMainSectionStore } from '../stores/mobile-main-section-store';
import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';

export function useMobileChatLandingPickerEffects(props: any) {
  const {
    hasLoadedChatLandingWorkspacePreferenceRef,
    chatLandingAglitOptions,
    selectedWorkspaceId,
    preferredWorkspaceId,
    hasUserSelectedWorkspaceRef,
    setSelectedWorkspaceId,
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
      (option: any) => option.id === selectedWorkspaceId
    );
    const preferredOption =
      chatLandingAglitOptions.find((option: any) => option.id === preferredWorkspaceId) ?? null;
    const shouldAdoptPreferredWorkspace =
      Boolean(preferredOption) &&
      preferredOption.id !== selectedWorkspaceId &&
      !hasUserSelectedWorkspaceRef.current &&
      (!hasSelectedOption ||
        !selectedWorkspaceId ||
        selectedWorkspaceId === DEFAULT_CHAT_LANDING_AGLIT_ID);
    if (!hasSelectedOption || shouldAdoptPreferredWorkspace) {
      hasUserSelectedWorkspaceRef.current = false;
      setSelectedWorkspaceId(preferredWorkspaceId);
      if (preferredOption) {
        setSelectedHomeScopeValue(buildHomeScopeValueForChatLandingAglit(preferredOption));
      }
    }
  }, [
    buildHomeScopeValueForChatLandingAglit,
    chatLandingAglitOptions,
    hasLoadedChatLandingWorkspacePreferenceRef,
    hasUserSelectedWorkspaceRef,
    preferredWorkspaceId,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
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
