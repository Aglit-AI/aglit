/** @jest-environment jsdom */
import { Root, createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { NewChatComposer } from './NewChatComposer';

let mockCapture: any;
const mockRecorder = {
  startRecording: jest.fn<Promise<void>, []>(async () => undefined),
  cancelRecording: jest.fn(),
  disconnectWebSocket: jest.fn(),
  recordingState: 'recording',
  audioLevel: 0,
  error: null,
};
jest.mock('@/hooks/useAudioRecorder', () => ({
  useAudioRecorder: (options: any) => {
    mockCapture = options;
    return mockRecorder;
  },
}));
jest.mock('@/hooks/useToast', () => ({ useToast: () => ({ error: jest.fn() }) }));
jest.mock('@/stores/attachmentStore', () => ({
  normalizePendingAttachments: () => [],
  useAttachmentStore: (selector: any) =>
    selector({
      attachments: {},
      clearPendingAttachment: jest.fn(),
      addPendingAttachments: jest.fn(),
      removePendingAttachment: jest.fn(),
    }),
}));
jest.mock('../shared/chatInputAttachmentUtils', () => ({
  buildAttachmentFromFile: jest.fn(),
  dataTransferHasFiles: () => false,
  formatFileSize: () => '',
  getFilesFromFileList: () => [],
  resolveAttachmentPreview: () => null,
}));
jest.mock('../PastedContentInput', () => ({ PastedContentInput: () => null }));
jest.mock('../shared/ChatAttachmentControls', () => ({ ChatAttachmentControls: () => null }));
jest.mock('./NewChatAttachmentChip', () => ({ NewChatAttachmentChip: () => null }));
jest.mock('../../../config/app-execution-context', () => ({
  isElectronDesktopContext: () => false,
}));
jest.mock('../voice/VoiceWaveButton', () => ({
  VoiceWaveButton: ({ onClick, disabled, label, iconOnly }: any) => (
    <button onClick={onClick} disabled={disabled} aria-label={label}>
      {iconOnly ? null : label}
    </button>
  ),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
describe('new-chat voice capture', () => {
  let host: HTMLDivElement;
  let root: Root;
  let launch: jest.Mock;
  beforeEach(async () => {
    jest.clearAllMocks();
    mockRecorder.startRecording.mockImplementation(async () => undefined);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    launch = jest.fn();
    await act(async () =>
      root.render(
        <NewChatComposer
          agentId="root-agent"
          agentDisplayName="Miki"
          attachmentSessionId="draft"
          draft=""
          onDraftChange={jest.fn()}
          onSubmit={jest.fn()}
          onStartVoice={launch}
          launchingText={false}
          launchingVoice={false}
          initializingSession={false}
          canSend={false}
        />
      )
    );
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  const click = async () =>
    act(async () => {
      const button = host.querySelector('button')!;
      expect(button).not.toBeNull();
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  it('shows an icon-only Speak action with an accessible label', () => {
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Speak');
    expect(host.textContent).not.toContain('Speak');
  });
  it('stays on the composer during silence and ignores finals after cancel', async () => {
    await click();
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Cancel listening');
    expect(host.textContent).not.toContain('Cancel listening');
    expect(mockCapture.sessionId).toBe('');
    expect(mockCapture.transcriptionOnly).toBe(true);
    await act(async () => mockCapture.onTranscription('   '));
    expect(launch).not.toHaveBeenCalled();
    await click();
    await act(async () => mockCapture.onTranscription('Late result'));
    expect(launch).not.toHaveBeenCalled();
    expect(mockRecorder.disconnectWebSocket).toHaveBeenCalled();
  });
  it('launches the first nonempty final exactly once', async () => {
    await click();
    await act(async () => {
      mockCapture.onTranscription('  Hello Miki  ');
      mockCapture.onTranscription('Hello Miki');
    });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledWith('Hello Miki');
  });
  it('keeps listening through punctuation-only finals before recognizing speech', async () => {
    await click();
    await act(async () => {
      mockCapture.onTranscription('-');
      mockCapture.onTranscription(' ... ');
      mockCapture.onTranscription('🎵');
    });
    expect(launch).not.toHaveBeenCalled();
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Cancel listening');
    await act(async () => mockCapture.onTranscription('  こんにちは  '));
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledWith('こんにちは');
  });
  it('dismisses the native text keyboard while listening without opening a chat', async () => {
    const postMessage = jest.fn();
    (window as any).ReactNativeWebView = { postMessage };
    await click();
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: 'mobileNewChatKeyboardDismiss' })
    );
    expect(mockRecorder.startRecording).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
    delete (window as any).ReactNativeWebView;
  });
  it('cleans up startup that finishes after cancellation', async () => {
    let finish!: () => void;
    mockRecorder.startRecording.mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    await click();
    await click();
    mockRecorder.cancelRecording.mockClear();
    mockRecorder.disconnectWebSocket.mockClear();
    await act(async () => finish());
    expect(mockRecorder.cancelRecording).toHaveBeenCalledTimes(1);
    expect(mockRecorder.disconnectWebSocket).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
  });
});
