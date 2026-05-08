import { create } from 'zustand';

export const useMobileChatSearchStore = create(set => ({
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
