import { act, fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { ChatInputPanel } from './ChatInputPanel';
import { prepareChatSend } from '../dialog/chatInputRuntimeState';

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../../../analytics', () => ({ __esModule: true, default: { trackEvent: jest.fn() } }));
jest.mock('../../../hooks/useToast', () => ({ useToast: () => ({ error: jest.fn() }) }));
jest.mock('../../../utils/debugFlags', () => ({ ENABLE_QUEUE_BUTTON_DEBUG_LOGS: false }));
jest.mock('../../../stores/attachmentStore', () => {
  const attachments = [{ name: 'photo.png', file: new File(['photo'], 'photo.png'), size: 5 }];
  const state = { attachments: { chat: attachments }, addPendingAttachments: jest.fn(),
    removePendingAttachment: jest.fn(), clearPendingAttachment: jest.fn() };
  return { useAttachmentStorageKey: () => 'chat', normalizePendingAttachments: (value: unknown) => value ?? [],
    useAttachmentStore: (selector: (value: unknown) => unknown) => selector(state) };
});
jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: (selector: (value: unknown) => unknown) => selector({
    activeSessions: {}, getActivityState: () => ({ isRunActive: false }),
  }),
}));
jest.mock('../../../stores/voiceSessionStore', () => ({
  useVoiceSession: () => ({ recordingState: 'idle', isVoiceMode: false, micAudioLevel: 0, ttsAudioLevel: 0 }),
  useVoiceSessionStore: (selector: (value: unknown) => unknown) => selector({ sessions: {}, requestVoiceStart: jest.fn(), requestVoiceStop: jest.fn() }),
}));
jest.mock('./useMobileChatViewport', () => ({ useMobileChatViewport() {} }));
jest.mock('./useMobileVoiceComposerFocus', () => ({ useMobileVoiceComposerFocus() {} }));
jest.mock('./ChatAttachmentControls', () => ({ ChatAttachmentControls: () => null }));
jest.mock('./AttachmentPill', () => ({ AttachmentPill: () => null }));
jest.mock('../voice/VoiceWaveButton', () => ({ VoiceWaveButton: () => null }));
jest.mock('./ProviderSelectorChips', () => ({ ProviderSelectorChips: () => null }));
jest.mock('./chatInputAttachmentUtils', () => ({
  formatFileSize: () => '5 B', resolveAttachmentPreview: () => ({ src: null, isImagePreview: false }),
  dataTransferHasFiles: () => false, getFilesFromFileList: () => [],
}));

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('clears the actual sent caption before attachment preparation when React has an older draft', async () => {
  const sent = jest.fn();
  let finish!: (value: string[]) => void;
  const preparing = new Promise<string[]>(resolve => { finish = resolve; });
  function Composer() {
    const [message, setMessage] = useState('Photo captio');
    return <ChatInputPanel sessionId="chat" followUpMessage={message} onMessageChange={setMessage}
      followUpDisabled={false} showUnsafeWarning={false} onSendClick={caption => {
        sent(caption);
        void prepareChatSend(caption ?? '', setMessage, () => preparing);
      }} />;
  }
  const view = render(<Composer />);
  const editor = view.container.querySelector('[contenteditable]') as HTMLElement;
  editor.focus();
  // Native DOM has the final character, but the input event's parent state is still behind.
  editor.textContent = 'Photo caption';
  fireEvent.click(view.getByRole('button', { name: 'chat.sendFollowUp' }));
  expect(sent).toHaveBeenCalledWith('Photo caption');
  expect(editor.textContent).toBe('');
  await act(async () => { finish(['photo payload']); await preparing; });
  expect(editor.textContent).toBe('');
});
