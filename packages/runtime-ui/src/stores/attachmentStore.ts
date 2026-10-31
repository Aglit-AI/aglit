/**
 * Attachment Store
 *
 * Manages pending attachment state for chat input, keyed by authenticated account, device and session.
 * Extracted from ChatDialog to reduce prop drilling and component complexity.
 *
 * Each chat session has its own pending attachments, allowing multiple
 * chat windows to work independently.
 */
import { create } from 'zustand';

import type { SessionMessageAttachment } from '@aglit-ai/types';

import { crossWindowSync } from './crossWindowSync';
import { useRemoteScopeStore } from './remoteScopeStore';
import { useWebChatDockStore } from './webChatDockStore';

/** UI-only draft identity. Never send this key as a runtime session ID. */
export const attachmentStorageKey = (
  sessionId: string, account: string | null, deviceId: string | null | undefined
): string => JSON.stringify(['attachment:v2', account, deviceId ?? null, sessionId]);

export function useAttachmentStorageKey(sessionId: string, deviceId?: string | null): string {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const selectedDeviceId = useRemoteScopeStore(state => state.deviceId);
  return attachmentStorageKey(sessionId, account, deviceId === undefined ? selectedDeviceId : deviceId);
}

/** Pending attachment with file and preview URL */
export type PendingAttachmentState = SessionMessageAttachment & {
  pendingAttachmentId?: string;
  file: File;
  previewUrl: string | null;
};

type PendingAttachmentEntry = PendingAttachmentState | PendingAttachmentState[] | null | undefined;

const EMPTY_PENDING_ATTACHMENTS: PendingAttachmentState[] = [];
const SINGLE_PENDING_ATTACHMENT_CACHE = new WeakMap<
  PendingAttachmentState,
  PendingAttachmentState[]
>();

export const normalizePendingAttachments = (
  attachmentEntry: PendingAttachmentEntry
): PendingAttachmentState[] => {
  if (!attachmentEntry) {
    return EMPTY_PENDING_ATTACHMENTS;
  }
  if (Array.isArray(attachmentEntry)) {
    return attachmentEntry;
  }
  const cachedEntry = SINGLE_PENDING_ATTACHMENT_CACHE.get(attachmentEntry);
  if (cachedEntry) {
    return cachedEntry;
  }
  const normalizedEntry = [attachmentEntry];
  SINGLE_PENDING_ATTACHMENT_CACHE.set(attachmentEntry, normalizedEntry);
  return normalizedEntry;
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
  attachments: Record<string, PendingAttachmentState[]>;

  /** Set a pending attachment for a session */
  setPendingAttachment: (sessionId: string, attachment: PendingAttachmentState | null) => void;

  /** Append pending attachments for a session */
  addPendingAttachments: (sessionId: string, attachments: PendingAttachmentState[]) => void;

  /** Get pending attachment for a session */
  getPendingAttachment: (sessionId: string) => PendingAttachmentState | null;

  /** Get pending attachments for a session */
  getPendingAttachments: (sessionId: string) => PendingAttachmentState[];

  /** Remove a pending attachment by index for a session */
  removePendingAttachment: (sessionId: string, index: number) => void;

  /** Clear the pending attachment for a session */
  clearPendingAttachment: (sessionId: string) => void;

  /** Consume a submitted snapshot without discarding attachments added during a send. */
  consumePendingAttachments: (sessionId: string, submitted: PendingAttachmentState[]) => void;

  /** Move only one owner's submitted snapshot without revoking its preview URLs. */
  transferPendingAttachments: (sourceKey: string, targetKey: string, submitted: PendingAttachmentState[]) => void;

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
      const current = normalizePendingAttachments(get().attachments[sessionId]);
      current.forEach(entry => {
        if (entry.previewUrl) {
          URL.revokeObjectURL(entry.previewUrl);
        }
      });

      if (attachment === null) {
        set(state => {
          const next = { ...state.attachments };
          delete next[sessionId];
          return { attachments: next };
        });
      } else {
        set(state => ({
          attachments: {
            ...state.attachments,
            [sessionId]: [
              {
                ...attachment,
                pendingAttachmentId: attachment.pendingAttachmentId ?? crypto.randomUUID(),
              },
            ],
          },
        }));
      }
    },

    addPendingAttachments: (sessionId, nextAttachments) => {
      const validAttachments = nextAttachments.filter(Boolean).map(attachment => ({
        ...attachment,
        pendingAttachmentId: attachment.pendingAttachmentId ?? crypto.randomUUID(),
      }));
      if (validAttachments.length === 0) {
        return;
      }
      set(state => ({
        attachments: {
          ...state.attachments,
          [sessionId]: [
            ...normalizePendingAttachments(state.attachments[sessionId]),
            ...validAttachments,
          ],
        },
      }));
    },

    getPendingAttachment: sessionId => {
      return normalizePendingAttachments(get().attachments[sessionId])[0] ?? null;
    },

    getPendingAttachments: sessionId => {
      return normalizePendingAttachments(get().attachments[sessionId]);
    },

    removePendingAttachment: (sessionId, index) => {
      const current = normalizePendingAttachments(get().attachments[sessionId]);
      const attachment = current[index];
      if (!attachment) {
        return;
      }
      if (attachment.previewUrl) {
        URL.revokeObjectURL(attachment.previewUrl);
      }
      set(state => {
        const currentForState = normalizePendingAttachments(state.attachments[sessionId]);
        const nextAttachments = currentForState.filter(
          (_, attachmentIndex) => attachmentIndex !== index
        );
        const next = { ...state.attachments };
        if (nextAttachments.length === 0) {
          delete next[sessionId];
        } else {
          next[sessionId] = nextAttachments;
        }
        return { attachments: next };
      });
    },

    clearPendingAttachment: sessionId => {
      const current = normalizePendingAttachments(get().attachments[sessionId]);
      current.forEach(entry => {
        if (entry.previewUrl) {
          URL.revokeObjectURL(entry.previewUrl);
        }
      });
      set(state => {
        const next = { ...state.attachments };
        delete next[sessionId];
        return { attachments: next };
      });
    },

    consumePendingAttachments: (sessionId, submitted) => {
      const submittedEntries = new Set(submitted);
      const submittedIds = new Set(
        submitted.map(entry => entry.pendingAttachmentId).filter(Boolean)
      );
      const wasSubmitted = (entry: PendingAttachmentState) =>
        submittedEntries.has(entry) ||
        Boolean(entry.pendingAttachmentId && submittedIds.has(entry.pendingAttachmentId));
      const current = normalizePendingAttachments(get().attachments[sessionId]);
      const consumed = current.filter(wasSubmitted);
      if (consumed.length === 0) return;
      consumed.forEach(entry => {
        if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
      });
      set(state => {
        const remaining = normalizePendingAttachments(state.attachments[sessionId]).filter(
          entry => !wasSubmitted(entry)
        );
        const attachments = { ...state.attachments };
        if (remaining.length) attachments[sessionId] = remaining;
        else delete attachments[sessionId];
        return { attachments };
      });
    },

    transferPendingAttachments: (sourceKey, targetKey, submitted) => {
      if (sourceKey === targetKey) return;
      const submittedEntries = new Set(submitted);
      const submittedIds = new Set(submitted.map(entry => entry.pendingAttachmentId).filter(Boolean));
      const matches = (entry: PendingAttachmentState) => submittedEntries.has(entry) ||
        Boolean(entry.pendingAttachmentId && submittedIds.has(entry.pendingAttachmentId));
      set(state => {
        const source = normalizePendingAttachments(state.attachments[sourceKey]);
        const moved = source.filter(matches);
        if (!moved.length) return state;
        const attachments = { ...state.attachments };
        const remaining = source.filter(entry => !matches(entry));
        if (remaining.length) attachments[sourceKey] = remaining;
        else delete attachments[sourceKey];
        attachments[targetKey] = [...normalizePendingAttachments(attachments[targetKey]), ...moved];
        return { attachments };
      });
    },

    getAttachmentSummary: sessionId => {
      const pendingAttachment =
        normalizePendingAttachments(get().attachments[sessionId])[0] ?? null;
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
