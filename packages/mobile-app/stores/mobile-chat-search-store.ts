import { create } from 'zustand';

import type { ConversationSearchResult } from '@aglit-ai/types';

type MobileChatSearchStoreState = {
  searchQuery: string;
  searchResults: ConversationSearchResult[];
  isSearching: boolean;
  showSearchResults: boolean;
  setSearchQuery: (value: string) => void;
  setSearchResults: (value: ConversationSearchResult[]) => void;
  setIsSearching: (value: boolean) => void;
  setShowSearchResults: (value: boolean) => void;
  clearSearchState: () => void;
};

export const useMobileChatSearchStore = create<MobileChatSearchStoreState>(set => ({
  searchQuery: '',
  searchResults: [],
  isSearching: false,
  showSearchResults: false,
  setSearchQuery: value => set({ searchQuery: value }),
  setSearchResults: value => set({ searchResults: value }),
  setIsSearching: value => set({ isSearching: value }),
  setShowSearchResults: value => set({ showSearchResults: value }),
  clearSearchState: () =>
    set({
      searchQuery: '',
      searchResults: [],
      isSearching: false,
      showSearchResults: false,
    }),
}));
