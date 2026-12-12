import { create } from 'zustand';

export const useTaskAttentionBadge = create<{ boardActive: boolean; count: number | null }>(() => ({
  boardActive: false,
  count: null,
}));
