import { useMemo } from 'react';

import { create } from 'zustand';

import { reportHandledError } from '../utils/handledErrors';

export interface Toast {
  id: string;
  message: string;
  type?: 'success' | 'error' | 'info';
  duration?: number;
}

interface ToastState {
  toasts: Toast[];
  addToast: (message: string, type?: 'success' | 'error' | 'info', duration?: number) => void;
  removeToast: (id: string) => void;
}

export const useToastStore = create<ToastState>(set => ({
  toasts: [],
  addToast: (message: string, type: 'success' | 'error' | 'info' = 'success', duration = 8000) => {
    const id = Math.random().toString(36).substring(7);
    if (type === 'error') reportHandledError('toast', message);
    // Two handlers can report one failure; show the same error once.
    set(state => type === 'error' && state.toasts.some(t => t.type === 'error' && t.message === message)
      ? state
      : { toasts: [...state.toasts, { id, message, type, duration }] });

    // Auto-remove after duration
    setTimeout(() => {
      set(state => ({
        toasts: state.toasts.filter(t => t.id !== id),
      }));
    }, duration);
  },
  removeToast: (id: string) => {
    set(state => ({
      toasts: state.toasts.filter(t => t.id !== id),
    }));
  },
}));

export function useToast() {
  const addToast = useToastStore(state => state.addToast);

  return useMemo(
    () => ({
      showToast: addToast,
      success: (message: string, duration?: number) => addToast(message, 'success', duration),
      error: (message: string, duration?: number) => addToast(message, 'error', duration),
      info: (message: string, duration?: number) => addToast(message, 'info', duration),
    }),
    [addToast]
  );
}
