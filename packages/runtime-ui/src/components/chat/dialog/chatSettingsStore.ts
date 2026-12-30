import { create } from 'zustand';

import { crossWindowSync } from '../../../stores/crossWindowSync';
import type {
  ChatSessionSettingsTab,
  SessionConfigSummary,
  ChatConfigSection,
} from './ChatSessionSettingsDialog';
import type { ToolSummaryItem } from '../shared/ToolSummaryRow';
import type { SessionProfilesSummary } from './SessionSecurityTab';

export interface SessionSettingsState {
  isOpen: boolean;
  activeTab: ChatSessionSettingsTab;
  configSection: ChatConfigSection;
  sessionConfigSummary: SessionConfigSummary;
  toolSummary: ToolSummaryItem[];
  sessionProfiles: SessionProfilesSummary;
  autoApproveTools: boolean;
  allowAgentViewUserActions: boolean;
  showHiddenMessages: boolean;
  closeResourcesLoading: boolean;
  chatTitle: string | null;
  renameSaving: boolean;
  deleteDisabled: boolean;
}

interface ChatSettingsStore {
  sessions: Record<string, SessionSettingsState>;
  openSettings: (sessionId: string, activeTab?: ChatSessionSettingsTab) => void;
  closeSettings: (sessionId: string) => void;
  setActiveTab: (sessionId: string, tab: ChatSessionSettingsTab) => void;
  updateSession: (sessionId: string, patch: Partial<SessionSettingsState>) => void;
  clearSession: (sessionId: string) => void;
  getSession: (sessionId: string) => SessionSettingsState | null;
}

export const DEFAULT_SESSION_CONFIG_SUMMARY: SessionConfigSummary = {
  provider: null,
  providerRaw: null,
  model: null,
  agentVersion: null,
  agentName: null,
};

const DEFAULT_SESSION_PROFILES: SessionProfilesSummary = {};

const createDefaultSessionState = (): SessionSettingsState => ({
  isOpen: false,
  activeTab: 'participants',
  configSection: 'session',
  sessionConfigSummary: DEFAULT_SESSION_CONFIG_SUMMARY,
  toolSummary: [],
  sessionProfiles: DEFAULT_SESSION_PROFILES,
  autoApproveTools: false,
  allowAgentViewUserActions: false,
  showHiddenMessages: false,
  closeResourcesLoading: false,
  chatTitle: null,
  renameSaving: false,
  deleteDisabled: false,
});

const ensureSession = (
  sessionId: string,
  sessions: Record<string, SessionSettingsState>
): Record<string, SessionSettingsState> => {
  if (sessions[sessionId]) {
    return sessions;
  }
  return { ...sessions, [sessionId]: createDefaultSessionState() };
};

export const useChatSettingsStore = create<ChatSettingsStore>()(
  crossWindowSync<ChatSettingsStore>('chat-settings-store', {
    include: ['sessions'],
    debounceMs: 50,
  })((set, get) => ({
    sessions: {},

    openSettings: (sessionId: string, activeTab: ChatSessionSettingsTab = 'details') => {
      set(state => {
        const next = ensureSession(sessionId, state.sessions);
        return {
          sessions: {
            ...next,
            [sessionId]: { ...next[sessionId], activeTab, isOpen: true },
          },
        };
      });
    },

    closeSettings: (sessionId: string) => {
      set(state => {
        const session = state.sessions[sessionId];
        if (!session) return state;
        return {
          sessions: { ...state.sessions, [sessionId]: { ...session, isOpen: false } },
        };
      });
    },

    setActiveTab: (sessionId: string, tab: ChatSessionSettingsTab) => {
      set(state => {
        const next = ensureSession(sessionId, state.sessions);
        return {
          sessions: {
            ...next,
            [sessionId]: { ...next[sessionId], activeTab: tab },
          },
        };
      });
    },

    updateSession: (sessionId: string, patch: Partial<SessionSettingsState>) => {
      set(state => {
        const next = ensureSession(sessionId, state.sessions);
        return {
          sessions: {
            ...next,
            [sessionId]: { ...next[sessionId], ...patch },
          },
        };
      });
    },

    clearSession: (sessionId: string) => {
      set(state => {
        if (!state.sessions[sessionId]) return state;
        const next = { ...state.sessions };
        delete next[sessionId];
        return { sessions: next };
      });
    },

    getSession: (sessionId: string) => {
      return get().sessions[sessionId] ?? null;
    },
  }))
);
