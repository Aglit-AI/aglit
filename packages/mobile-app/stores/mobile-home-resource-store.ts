import { create } from 'zustand';

import type {
  AgentSummary,
  ConversationSummary,
  HomeTrackedReference,
  TaskSummary,
} from '../types/mobileApp';

type StateUpdater<T> = T | ((current: T) => T);
type CachedConversationInput = Partial<ConversationSummary> & {
  id: string;
  workspaceId?: string | null;
};

type MobileHomeResourceState = {
  agents: AgentSummary[];
  agentsLoading: boolean;
  agentsError: string | null;
  availableHomeReferences: HomeTrackedReference[];
  selectedHomeScopeValue: string;
  chats: ConversationSummary[];
  chatsLoading: boolean;
  chatsError: string | null;
  totalChatCount: number;
  chatFetchLimit: number;
  isLoadingMoreChats: boolean;
  tasks: TaskSummary[];
  tasksLoading: boolean;
  runningTaskId: string | null;
  initializeDefaults: (defaults: {
    selectedHomeScopeValue: string;
    chatFetchLimit: number;
  }) => void;
  setAgents: (value: StateUpdater<AgentSummary[]>) => void;
  setAgentsLoading: (value: StateUpdater<boolean>) => void;
  setAgentsError: (value: StateUpdater<string | null>) => void;
  setAvailableHomeReferences: (value: StateUpdater<HomeTrackedReference[]>) => void;
  setSelectedHomeScopeValue: (value: StateUpdater<string>) => void;
  setChats: (value: StateUpdater<ConversationSummary[]>) => void;
  setChatsLoading: (value: StateUpdater<boolean>) => void;
  setChatsError: (value: StateUpdater<string | null>) => void;
  setTotalChatCount: (value: StateUpdater<number>) => void;
  setChatFetchLimit: (value: StateUpdater<number>) => void;
  setIsLoadingMoreChats: (value: StateUpdater<boolean>) => void;
  setTasks: (value: StateUpdater<TaskSummary[]>) => void;
  setTasksLoading: (value: StateUpdater<boolean>) => void;
  setRunningTaskId: (value: StateUpdater<string | null>) => void;
  resetHomeResources: (defaults?: {
    selectedHomeScopeValue?: string;
    chatFetchLimit?: number;
  }) => void;
};

const resolveUpdater = <T>(value: StateUpdater<T>, current: T): T =>
  typeof value === 'function' ? (value as (current: T) => T)(current) : value;

const initialState = {
  agents: [] as AgentSummary[],
  agentsLoading: false,
  agentsError: null as string | null,
  availableHomeReferences: [] as HomeTrackedReference[],
  selectedHomeScopeValue: '',
  chats: [] as ConversationSummary[],
  chatsLoading: false,
  chatsError: null as string | null,
  totalChatCount: 0,
  chatFetchLimit: 0,
  isLoadingMoreChats: false,
  tasks: [] as TaskSummary[],
  tasksLoading: false,
  runningTaskId: null as string | null,
};

export const useMobileHomeResourceStore = create<MobileHomeResourceState>((set, get) => ({
  ...initialState,
  initializeDefaults: defaults =>
    set(state => ({
      selectedHomeScopeValue: state.selectedHomeScopeValue || defaults.selectedHomeScopeValue,
      chatFetchLimit: state.chatFetchLimit > 0 ? state.chatFetchLimit : defaults.chatFetchLimit,
    })),
  setAgents: value => set(state => ({ agents: resolveUpdater(value, state.agents) })),
  setAgentsLoading: value =>
    set(state => ({ agentsLoading: resolveUpdater(value, state.agentsLoading) })),
  setAgentsError: value =>
    set(state => ({ agentsError: resolveUpdater(value, state.agentsError) })),
  setAvailableHomeReferences: value =>
    set(state => ({
      availableHomeReferences: resolveUpdater(value, state.availableHomeReferences),
    })),
  setSelectedHomeScopeValue: value =>
    set(state => ({
      selectedHomeScopeValue: resolveUpdater(value, state.selectedHomeScopeValue),
    })),
  setChats: value => set(state => ({ chats: resolveUpdater(value, state.chats) })),
  setChatsLoading: value =>
    set(state => ({ chatsLoading: resolveUpdater(value, state.chatsLoading) })),
  setChatsError: value =>
    set(state => ({ chatsError: resolveUpdater(value, state.chatsError) })),
  setTotalChatCount: value =>
    set(state => ({ totalChatCount: resolveUpdater(value, state.totalChatCount) })),
  setChatFetchLimit: value =>
    set(state => ({ chatFetchLimit: resolveUpdater(value, state.chatFetchLimit) })),
  setIsLoadingMoreChats: value =>
    set(state => ({ isLoadingMoreChats: resolveUpdater(value, state.isLoadingMoreChats) })),
  setTasks: value => set(state => ({ tasks: resolveUpdater(value, state.tasks) })),
  setTasksLoading: value =>
    set(state => ({ tasksLoading: resolveUpdater(value, state.tasksLoading) })),
  setRunningTaskId: value =>
    set(state => ({ runningTaskId: resolveUpdater(value, state.runningTaskId) })),
  resetHomeResources: defaults =>
    set({
      ...initialState,
      selectedHomeScopeValue:
        defaults?.selectedHomeScopeValue ?? get().selectedHomeScopeValue ?? '',
      chatFetchLimit: defaults?.chatFetchLimit ?? get().chatFetchLimit ?? 0,
    }),
}));

export const upsertMobileCachedConversation = (input: CachedConversationInput): void => {
  const normalizedId = typeof input.id === 'string' ? input.id.trim() : '';
  if (!normalizedId) {
    return;
  }

  useMobileHomeResourceStore.getState().setChats(previous => {
    const existing = previous.find(conversation => conversation.id === normalizedId);
    const mergedSessionContext = {
      ...(existing?.sessionContext ?? {}),
      ...(input.sessionContext ?? {}),
    };
    const merged = {
      ...(existing ?? {}),
      ...input,
      id: normalizedId,
      agentName:
        input.agentName ??
        existing?.agentName ??
        (typeof input.agentId === 'string' && input.agentId.trim().length > 0
          ? input.agentId.trim()
          : 'Assistant'),
      lastActivity:
        input.lastActivity ??
        existing?.lastActivity ??
        new Date().toISOString(),
      messageCount:
        typeof input.messageCount === 'number'
          ? input.messageCount
          : (existing?.messageCount ?? 0),
      toolExecutionCount:
        typeof input.toolExecutionCount === 'number'
          ? input.toolExecutionCount
          : (existing?.toolExecutionCount ?? 0),
      sessionContext: mergedSessionContext,
    } as ConversationSummary;

    return [merged, ...previous.filter(conversation => conversation.id !== normalizedId)];
  });

  useMobileHomeResourceStore.getState().setTotalChatCount(previous =>
    previous > 0 ? previous : useMobileHomeResourceStore.getState().chats.length
  );
};
