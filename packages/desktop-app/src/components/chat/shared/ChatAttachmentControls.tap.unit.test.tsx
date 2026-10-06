import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { type AttachmentProps, ChatAttachmentControls } from './ChatAttachmentControls';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) =>
      ({
        'chat.attachContent': 'Attach content',
        'chat.uploadFile': 'Upload File',
        'chat.captureApp': 'Capture App',
        'chat.captureCamera': 'Capture Camera',
        'chat.captureAudio': 'Capture Audio',
        'chat.captureVideo': 'Record Video',
        'chat.sketchPad': 'Sketch',
      })[key] ?? key,
  }),
}));
jest.mock('../../../analytics', () => ({ __esModule: true, default: { trackEvent: jest.fn() } }));
jest.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ error: jest.fn(), info: jest.fn() }),
}));
jest.mock('../../../stores/attachmentStore', () => ({
  normalizePendingAttachments: (value: unknown) => value ?? [],
  useAttachmentStore: (selector: (state: unknown) => unknown) => selector({ attachments: {} }),
}));
jest.mock('../../../stores/liveStreamStore', () => ({ useLiveStreamStore: jest.fn() }));
jest.mock('../AppPickerDialog', () => ({ AppPickerDialog: () => null }));
jest.mock('../AudioCaptureDialog', () => ({ AudioCaptureDialog: () => null }));
jest.mock('../CameraCaptureDialog', () => ({ CameraCaptureDialog: () => null }));
jest.mock('../SketchCaptureDialog', () => ({ SketchCaptureDialog: () => null }));
jest.mock('../VideoCaptureDialog', () => ({ VideoCaptureDialog: () => null }));

describe('ChatAttachmentControls pointer selection', () => {
  it.each<[number, boolean]>([
    [1280, false],
    [390, false],
    [1280, true],
    [390, true],
  ])(
    'executes every portaled attachment action at viewport width %i while streaming=%s',
    async (width, streaming) => {
      const originalWidth = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      const attachment: AttachmentProps = {
        fileInputRef: { current: null },
        onFileSelect: jest.fn(),
        onAttachmentClick: jest.fn(),
        onSelectAppClick: jest.fn(),
        onSelectCameraClick: jest.fn(),
        onSelectAudioClick: jest.fn(),
        onSelectVideoClick: jest.fn(),
        onSelectSketchClick: jest.fn(),
      };
      try {
        await act(async () =>
          root.render(
            <ChatAttachmentControls
              sessionId="attachment-qa"
              isInlineLayout={false}
              isSending={streaming}
              isStreaming={streaming}
              allowWhileStreaming
              attachmentOverride={attachment}
            />
          )
        );
        const trigger = host.querySelector<HTMLButtonElement>('[data-chat-attachment-trigger]')!;
        expect(trigger.disabled).toBe(false);
        for (const [label, callback] of [
          ['Upload File', attachment.onAttachmentClick],
          ['Capture App', attachment.onSelectAppClick],
          ['Capture Camera', attachment.onSelectCameraClick],
          ['Capture Audio', attachment.onSelectAudioClick],
          ['Record Video', attachment.onSelectVideoClick],
          ['Sketch', attachment.onSelectSketchClick],
        ] as const) {
          await act(async () => trigger.click());
          const item = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
            button => button.textContent === label
          )!;
          expect(item).toBeDefined();
          expect(host.contains(item)).toBe(false);
          expect(
            document.querySelector('[data-responsive-overlay-layout="mobile-sheet"]')
          ).toBeNull();
          // Flush the press independently: the former document mousedown listener
          // unmounted this portaled item before the subsequent click could fire.
          await act(async () => {
            item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
          });
          expect(item.isConnected).toBe(true);
          await act(async () => {
            item.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            item.click();
          });
          expect(callback).toHaveBeenCalledTimes(1);
          expect(trigger.getAttribute('aria-expanded')).toBe('false');
        }
      } finally {
        await act(async () => root.unmount());
        host.remove();
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      }
    }
  );
});
