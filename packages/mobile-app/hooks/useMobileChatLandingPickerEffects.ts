import { useEffect } from 'react';

import { useMobileMainSectionStore } from '../stores/mobile-main-section-store';
import { useChatLandingPickerStateStore } from '../stores/chat-landing-picker-state-store';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';

export function useMobileChatLandingPickerEffects(props: any) {
  const {
    chatLandingAglitOptions,
    selectedWorkspaceId,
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
    const preferredOption =
      chatLandingAglitOptions.find(
        (option: any) => option.id !== DEFAULT_CHAT_LANDING_AGLIT_ID && option.kind === 'reference'
      ) ??
      chatLandingAglitOptions.find((option: any) => option.id === DEFAULT_CHAT_LANDING_AGLIT_ID) ??
      chatLandingAglitOptions[0] ??
      null;
    const hasSelectedOption = chatLandingAglitOptions.some(
      (option: any) => option.id === selectedWorkspaceId
    );
    const shouldPromoteFromDefault =
      !hasUserSelectedWorkspaceRef.current &&
      selectedWorkspaceId === DEFAULT_CHAT_LANDING_AGLIT_ID &&
      preferredOption?.id &&
      preferredOption.id !== DEFAULT_CHAT_LANDING_AGLIT_ID;
    if (!hasSelectedOption || shouldPromoteFromDefault) {
      if (!preferredOption) {
        return;
      }
      hasUserSelectedWorkspaceRef.current = false;
      setSelectedWorkspaceId(preferredOption.id);
      setSelectedHomeScopeValue(buildHomeScopeValueForChatLandingAglit(preferredOption));
    }
  }, [
    buildHomeScopeValueForChatLandingAglit,
    chatLandingAglitOptions,
    hasUserSelectedWorkspaceRef,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    setSelectedHomeScopeValue,
  ]);

  useEffect(() => {
    if (!hasSession || !selectedChatLandingAgentId || !selectedChatLandingAglit?.id) {
      return;
    }
    void loadChatLandingFeed(selectedChatLandingAgentId, selectedChatLandingAglit.id);
  }, [
    hasSession,
    loadChatLandingFeed,
    selectedChatLandingAgentId,
    selectedChatLandingAglit?.id,
  ]);

  useEffect(() => {
    if (!hasSession || !hasActiveChatLandingPersonalizationRun) {
      if (chatLandingPersonalizationWasRunningRef.current) {
        chatLandingPersonalizationWasRunningRef.current = false;
        void loadChatLandingFeed(selectedChatLandingAgentId, selectedChatLandingAglit.id);
      }
      return;
    }
    chatLandingPersonalizationWasRunningRef.current = true;
    const interval = setInterval(() => {
      void loadChatLandingFeed(selectedChatLandingAgentId, selectedChatLandingAglit.id);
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
