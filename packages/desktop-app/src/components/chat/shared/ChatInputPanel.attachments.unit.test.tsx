import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { ChatInputPanel } from './ChatInputPanel';

let mockAttachments: unknown[] = [];
jest.mock('../../../utils/debugFlags', () => ({
  ENABLE_QUEUE_BUTTON_DEBUG_LOGS: false,
}));
jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('../../../analytics', () => ({
  __esModule: true,
  default: { trackEvent: jest.fn() },
}));
jest.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ error: jest.fn() }),
}));
jest.mock('../../../stores/attachmentStore', () => ({
  normalizePendingAttachments: (value: unknown) => value ?? [],
  useAttachmentStore: (selector: (state: unknown) => unknown) =>
    selector({
      attachments: { 'send-qa': mockAttachments },
      addPendingAttachments: jest.fn(),
      removePendingAttachment: jest.fn(),
      clearPendingAttachment: jest.fn(),
    }),
}));
jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: (selector: (state: unknown) => unknown) =>
    selector({
      activeSessions: { 'send-qa': { isStreaming: true } },
      getActivityState: () => ({ isRunActive: true }),
    }),
}));
jest.mock('../../../stores/voiceSessionStore', () => ({
  useVoiceSession: () => ({ recordingState: 'idle', isVoiceMode: false }),
  useVoiceSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: {},
      requestVoiceStart: jest.fn(),
      requestVoiceStop: jest.fn(),
      clearSuggestion: jest.fn(),
    }),
}));
jest.mock('./useMobileChatViewport', () => ({
  useMobileChatViewport: () => undefined,
}));
jest.mock('./useMobileVoiceComposerFocus', () => ({
  useMobileVoiceComposerFocus: () => undefined,
}));
jest.mock('./ChatAttachmentControls', () => ({
  ChatAttachmentControls: () => null,
}));
jest.mock('./TodoListDialog', () => ({
  TodoListDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-checklist-open /> : null,
}));
jest.mock('./ProviderSelectorChips', () => ({
  ProviderSelectorChips: () => null,
}));
jest.mock('../voice/VoiceWaveButton', () => ({ VoiceWaveButton: () => null }));

describe('active chat attachment send button', () => {
  it('opens the checklist without submitting an attachment as text', async () => {
    mockAttachments = [
      {
        name: 'probe.png',
        file: new File(['image'], 'probe.png', { type: 'image/png' }),
      },
    ];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onEnqueue = jest.fn<(messageOverride?: string) => void>();
    try {
      await act(async () =>
        root.render(
          <ChatInputPanel
            sessionId="send-qa"
            showUnsafeWarning={false}
            followUpMessage="image follow-up"
            onMessageChange={jest.fn()}
            onSendClick={jest.fn()}
            onAbort={jest.fn()}
            followUpDisabled={false}
            todo={{
              onQueueClick: jest.fn<(messageOverride?: string) => void>(),
              onEnqueueClick: onEnqueue,
            }}
          />
        )
      );
      await act(async () =>
        host.querySelector<HTMLButtonElement>('button[aria-label="chat.viewChecklist"]')!.click()
      );
      expect(onEnqueue).not.toHaveBeenCalled();
      expect(host.querySelector('[data-checklist-open]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      mockAttachments = [];
    }
  });

  it('respects the send-disabled guard with an attachment draft', async () => {
    mockAttachments = [
      {
        name: 'probe.png',
        file: new File(['image'], 'probe.png', { type: 'image/png' }),
      },
    ];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onSend = jest.fn<(messageOverride?: string) => void>();
    const onQueue = jest.fn<(messageOverride?: string) => void>();
    try {
      await act(async () =>
        root.render(
          <ChatInputPanel
            sessionId="send-qa"
            showUnsafeWarning={false}
            followUpMessage="image follow-up"
            onMessageChange={jest.fn()}
            onSendClick={onSend}
            onAbort={jest.fn()}
            followUpDisabled
            todo={{ onQueuePendingMessage: onQueue }}
          />
        )
      );
      const send = host.querySelector<HTMLButtonElement>('button[aria-label="chat.sendFollowUp"]')!;
      expect(send.disabled).toBe(true);
      await act(async () => send.click());
      expect(onSend).not.toHaveBeenCalled();
      expect(onQueue).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      mockAttachments = [];
    }
  });

  it.each<[number, string]>([
    [1280, 'image follow-up'],
    [390, 'image follow-up'],
    [1280, ''],
    [390, ''],
  ])('sends the attachment draft at width %i with text "%s"', async (width, message) => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: width,
    });
    mockAttachments = [
      {
        name: 'probe.png',
        type: 'file',
        file: new File(['image'], 'probe.png', { type: 'image/png' }),
      },
    ];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onSend = jest.fn<(messageOverride?: string) => void>();
    const onQueue = jest.fn<(messageOverride?: string) => void>();
    const onAbort = jest.fn();
    try {
      await act(async () =>
        root.render(
          <ChatInputPanel
            sessionId="send-qa"
            showUnsafeWarning={false}
            followUpMessage={message}
            onMessageChange={jest.fn()}
            onSendClick={onSend}
            onAbort={onAbort}
            followUpDisabled={false}
            todo={{ onQueuePendingMessage: onQueue }}
          />
        )
      );
      const send = host.querySelector<HTMLButtonElement>('button[aria-label="chat.sendFollowUp"]');
      expect(send).not.toBeNull();
      expect(send!.disabled).toBe(false);
      await act(async () => send!.click());
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(onSend).toHaveBeenCalledWith(message);
      expect(onQueue).not.toHaveBeenCalled();
      expect(onAbort).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      mockAttachments = [];
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: originalWidth,
      });
    }
  });

  it('continues to queue text-only follow-ups', async () => {
    mockAttachments = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onSend = jest.fn<(messageOverride?: string) => void>();
    const onQueue = jest.fn<(messageOverride?: string) => void>();
    try {
      await act(async () =>
        root.render(
          <ChatInputPanel
            sessionId="send-qa"
            showUnsafeWarning={false}
            followUpMessage="text follow-up"
            onMessageChange={jest.fn()}
            onSendClick={onSend}
            onAbort={jest.fn()}
            followUpDisabled={false}
            todo={{ onQueuePendingMessage: onQueue }}
          />
        )
      );
      await act(async () =>
        host.querySelector<HTMLButtonElement>('button[aria-label="chat.sendFollowUp"]')!.click()
      );
      expect(onQueue).toHaveBeenCalledWith('text follow-up');
      expect(onSend).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
