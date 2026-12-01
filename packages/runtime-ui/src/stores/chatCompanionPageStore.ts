import { create } from 'zustand';

/**
 * An app page that a chat treats as a live stream, like a desktop or phone stream: it shows
 * full size on the chat's stage when selected and as a live thumbnail otherwise.
 */
export type ChatCompanionPage = 'tasks' | 'projects';

interface PageStreamTarget {
  element: HTMLElement;
  page: ChatCompanionPage;
}

interface ChatCompanionPageState {
  /** Page stream each chat was opened from. */
  pages: Record<string, ChatCompanionPage>;
  /** Projects tab (?view= value) each project chat was opened from. */
  projectViews: Record<string, string>;
  /** Chats whose stage currently shows the desktop instead of their page. */
  showingDesktop: Record<string, boolean>;
  /** Stage area the selected page stream fills. */
  stage: PageStreamTarget | null;
  /** Thumbnail the unselected page stream previews into. */
  thumbnail: PageStreamTarget | null;
  /** Layer page stream surfaces render into, so moving between stage and thumbnail keeps them mounted. */
  layer: HTMLElement | null;
  setPage(sessionId: string, page: ChatCompanionPage, projectView?: string | null): void;
  showDesktop(sessionId: string, showing: boolean): void;
  setStage(element: HTMLElement | null, page: ChatCompanionPage | null): void;
  setThumbnail(element: HTMLElement | null, page: ChatCompanionPage | null): void;
  setLayer(layer: HTMLElement | null): void;
}

const target = (element: HTMLElement | null, page: ChatCompanionPage | null) =>
  element && page ? { element, page } : null;

export const useChatCompanionPageStore = create<ChatCompanionPageState>(set => ({
  pages: {},
  projectViews: {},
  showingDesktop: {},
  stage: null,
  thumbnail: null,
  layer: null,
  setPage: (sessionId, page, projectView) =>
    set(state => ({
      pages: { ...state.pages, [sessionId]: page },
      projectViews: projectView ? { ...state.projectViews, [sessionId]: projectView } : state.projectViews,
      showingDesktop: { ...state.showingDesktop, [sessionId]: false },
    })),
  showDesktop: (sessionId, showing) =>
    set(state => ({ showingDesktop: { ...state.showingDesktop, [sessionId]: showing } })),
  setStage: (element, page) => set({ stage: target(element, page) }),
  setThumbnail: (element, page) => set({ thumbnail: target(element, page) }),
  setLayer: layer => set({ layer }),
}));

export const CHAT_COMPANION_PAGE_LABELS: Record<ChatCompanionPage, string> = {
  tasks: 'Tasks',
  projects: 'Projects',
};
