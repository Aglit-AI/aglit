import { useEffect, useRef, useState } from 'react';

import { useMobileChatHistoryStateStore } from '../../stores/mobile-chat-history-state-store';

export function useHomeResourceState({ defaultHomeScopeValue, defaultChatFetchLimit }) {
  const setChatHistoryDrawerInputState = useMobileChatHistoryStateStore(
    state => state.setDrawerInputState
  );
  const [agents, setAgents] = useState([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [agentsError, setAgentsError] = useState(null);
  const [availableHomeReferences, setAvailableHomeReferences] = useState([]);
  const [selectedHomeScopeValue, setSelectedHomeScopeValue] = useState(defaultHomeScopeValue);
  const hasLoadedHomeScopePreferenceRef = useRef(false);
  const hasLoadedChatLandingWorkspacePreferenceRef = useRef(false);
  const [chats, setChats] = useState([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsError, setChatsError] = useState(null);
  const [totalChatCount, setTotalChatCount] = useState(0);
  const [chatFetchLimit, setChatFetchLimit] = useState(defaultChatFetchLimit);
  const [isLoadingMoreChats, setIsLoadingMoreChats] = useState(false);
  const chatFetchInFlightRef = useRef(false);
  const [tasks, setTasks] = useState([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [runningTaskId, setRunningTaskId] = useState(null);
  const [homeWidgets, setHomeWidgets] = useState([]);
  const [homeWidgetsLoading, setHomeWidgetsLoading] = useState(false);
  const homeWidgetsRefreshInFlightRef = useRef(false);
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
    homeWidgets,
    setHomeWidgets,
    homeWidgetsLoading,
    setHomeWidgetsLoading,
    homeWidgetsRefreshInFlightRef,
  };
}
