import { useEffect, useRef } from 'react';

import { useMobileChatHistoryStateStore } from '../../stores/mobile-chat-history-state-store';
import { useMobileHomeResourceStore } from '../../stores/mobile-home-resource-store';

type UseHomeResourceStateProps = {
  defaultHomeScopeValue: string;
  defaultChatFetchLimit: number;
};

export function useHomeResourceState({
  defaultHomeScopeValue,
  defaultChatFetchLimit,
}: UseHomeResourceStateProps) {
  const setChatHistoryDrawerInputState = useMobileChatHistoryStateStore(
    state => state.setDrawerInputState
  );
  const agents = useMobileHomeResourceStore(state => state.agents);
  const setAgents = useMobileHomeResourceStore(state => state.setAgents);
  const agentsLoading = useMobileHomeResourceStore(state => state.agentsLoading);
  const setAgentsLoading = useMobileHomeResourceStore(state => state.setAgentsLoading);
  const agentsError = useMobileHomeResourceStore(state => state.agentsError);
  const setAgentsError = useMobileHomeResourceStore(state => state.setAgentsError);
  const availableHomeReferences = useMobileHomeResourceStore(
    state => state.availableHomeReferences
  );
  const setAvailableHomeReferences = useMobileHomeResourceStore(
    state => state.setAvailableHomeReferences
  );
  const selectedHomeScopeValue = useMobileHomeResourceStore(
    state => state.selectedHomeScopeValue
  );
  const setSelectedHomeScopeValue = useMobileHomeResourceStore(
    state => state.setSelectedHomeScopeValue
  );
  const chats = useMobileHomeResourceStore(state => state.chats);
  const setChats = useMobileHomeResourceStore(state => state.setChats);
  const chatsLoading = useMobileHomeResourceStore(state => state.chatsLoading);
  const setChatsLoading = useMobileHomeResourceStore(state => state.setChatsLoading);
  const chatsError = useMobileHomeResourceStore(state => state.chatsError);
  const setChatsError = useMobileHomeResourceStore(state => state.setChatsError);
  const totalChatCount = useMobileHomeResourceStore(state => state.totalChatCount);
  const setTotalChatCount = useMobileHomeResourceStore(state => state.setTotalChatCount);
  const chatFetchLimit = useMobileHomeResourceStore(state => state.chatFetchLimit);
  const setChatFetchLimit = useMobileHomeResourceStore(state => state.setChatFetchLimit);
  const isLoadingMoreChats = useMobileHomeResourceStore(state => state.isLoadingMoreChats);
  const setIsLoadingMoreChats = useMobileHomeResourceStore(state => state.setIsLoadingMoreChats);
  const tasks = useMobileHomeResourceStore(state => state.tasks);
  const setTasks = useMobileHomeResourceStore(state => state.setTasks);
  const tasksLoading = useMobileHomeResourceStore(state => state.tasksLoading);
  const setTasksLoading = useMobileHomeResourceStore(state => state.setTasksLoading);
  const runningTaskId = useMobileHomeResourceStore(state => state.runningTaskId);
  const setRunningTaskId = useMobileHomeResourceStore(state => state.setRunningTaskId);
  const initializeDefaults = useMobileHomeResourceStore(state => state.initializeDefaults);
  const hasLoadedHomeScopePreferenceRef = useRef(false);
  const hasLoadedChatLandingWorkspacePreferenceRef = useRef(false);
  const chatFetchInFlightRef = useRef(false);

  useEffect(() => {
    initializeDefaults({
      selectedHomeScopeValue: defaultHomeScopeValue,
      chatFetchLimit: defaultChatFetchLimit,
    });
  }, [defaultChatFetchLimit, defaultHomeScopeValue, initializeDefaults]);

  useEffect(() => {
    setChatHistoryDrawerInputState({
      chatsLoading,
      chatsError,
      chats,
      totalChatCount,
      chatFetchLimit,
      chatFetchInFlightRef,
      isLoadingMoreChats,
    });
  }, [
    chatFetchInFlightRef,
    chatFetchLimit,
    chats,
    chatsError,
    chatsLoading,
    isLoadingMoreChats,
    setChatHistoryDrawerInputState,
    totalChatCount,
  ]);

  return {
    agents,
    setAgents,
    agentsLoading,
    setAgentsLoading,
    agentsError,
    setAgentsError,
    availableHomeReferences,
    setAvailableHomeReferences,
    selectedHomeScopeValue,
    setSelectedHomeScopeValue,
    hasLoadedHomeScopePreferenceRef,
    hasLoadedChatLandingWorkspacePreferenceRef,
    chats,
    setChats,
    chatsLoading,
    setChatsLoading,
    chatsError,
    setChatsError,
    totalChatCount,
    setTotalChatCount,
    chatFetchLimit,
    setChatFetchLimit,
    isLoadingMoreChats,
    setIsLoadingMoreChats,
    chatFetchInFlightRef,
    tasks,
    setTasks,
    tasksLoading,
    setTasksLoading,
    runningTaskId,
    setRunningTaskId,
  };
}
