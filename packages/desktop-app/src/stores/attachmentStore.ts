/**
 * Attachment Store
 *
 * Manages pending attachment state for chat input, keyed by session ID.
 * Extracted from ChatDialog to reduce prop drilling and component complexity.
 *
 * Each chat session has its own pending attachment, allowing multiple
 * chat windows to work independently.
 */
import { create } from 'zustand';

import type { SessionMessageAttachment } from '@aglit-ai/types';

import { crossWindowSync } from './crossWindowSync';

/** Pending attachment with file and preview URL */
export type PendingAttachmentState = SessionMessageAttachment & {
  file: File;
  previewUrl: string | null;
};

/** Computed summary for displaying attachment info */
export interface AttachmentSummary {
  name: string;
  sizeLabel: string | null;
  icon: string | null;
  subtitle: string | null;
}

interface AttachmentState {
  /** Pending attachments keyed by session ID */
  attachments: Record<string, PendingAttachmentState>;

  /** Set a pending attachment for a session */
  setPendingAttachment: (sessionId: string, attachment: PendingAttachmentState | null) => void;

  /** Get pending attachment for a session */
  getPendingAttachment: (sessionId: string) => PendingAttachmentState | null;

  /** Clear the pending attachment for a session */
  clearPendingAttachment: (sessionId: string) => void;

  /** Get computed attachment summary for a session */
  getAttachmentSummary: (sessionId: string) => AttachmentSummary | null;

  /** Read attachment file as base64 (static utility) */
  readAttachmentAsBase64: (file: File) => Promise<string>;
}

const formatFileSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const formatted =
    value >= 10 || unitIndex === 0 ? Math.round(value).toString() : value.toFixed(1);
  return `${formatted} ${units[unitIndex]}`;
};

export const useAttachmentStore = create<AttachmentState>()(
  crossWindowSync<AttachmentState>('attachment-store', {
    include: ['attachments'],
    debounceMs: 50,
  })((set, get) => ({
    attachments: {},

    setPendingAttachment: (sessionId, attachment) => {
      const current = get().attachments[sessionId];
      // Revoke old preview URL if replacing
      if (current?.previewUrl) {
        URL.revokeObjectURL(current.previewUrl);
      }

      if (attachment === null) {
        // Remove from map
        set(state => {
          const next = { ...state.attachments };
          delete next[sessionId];
          return { attachments: next };
        });
      } else {
        set(state => ({
          attachments: { ...state.attachments, [sessionId]: attachment },
        }));
      }
    },

    getPendingAttachment: sessionId => {
      return get().attachments[sessionId] ?? null;
    },

    clearPendingAttachment: sessionId => {
      const current = get().attachments[sessionId];
      if (current?.previewUrl) {
        URL.revokeObjectURL(current.previewUrl);
      }
      set(state => {
        const next = { ...state.attachments };
        delete next[sessionId];
        return { attachments: next };
      });
    },

    getAttachmentSummary: sessionId => {
      const pendingAttachment = get().attachments[sessionId];
      if (!pendingAttachment) {
        return null;
      }

      const rawName =
        typeof pendingAttachment.name === 'string' && pendingAttachment.name.trim().length > 0
          ? pendingAttachment.name.trim()
          : null;
      const name = rawName ?? pendingAttachment.file.name ?? 'attachment';
      const sizeLabel =
        Number.isFinite(pendingAttachment.size) && pendingAttachment.size
          ? formatFileSize(pendingAttachment.size)
          : null;

      return {
        name,
        sizeLabel,
        icon: pendingAttachment.appIcon ?? null,
        subtitle: pendingAttachment.windowName ?? pendingAttachment.appName ?? null,
      };
    },

    readAttachmentAsBase64: (file: File): Promise<string> => {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Failed to read attachment'));
        reader.onload = () => {
          const { result } = reader;
          if (typeof result === 'string') {
            const commaIndex = result.indexOf(',');
            const base64 = commaIndex >= 0 ? result.slice(commaIndex + 1) : result;
            resolve(base64);
            return;
          }
          reject(new Error('Unsupported attachment encoding'));
        };
        reader.readAsDataURL(file);
      });
    },
  }))
);
