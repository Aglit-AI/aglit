import React from 'react';
import { act, render } from '@testing-library/react';
import { useChatDialogExamplePhrases } from './useChatDialogExamplePhrases';

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }), { virtual: true });
jest.mock('../../../utils/debugFlags', () => ({ ENABLE_QUEUE_BUTTON_DEBUG_LOGS: false }));
jest.mock('../../../analytics', () => ({ __esModule: true, default: { track: jest.fn() } }));
jest.mock('../../../hooks/useToast', () => ({ useToast: () => ({ error: jest.fn() }) }));
jest.mock('../../../stores/voiceSessionStore', () => ({
  useVoiceSession: () => ({ recordingState: 'idle', isVoiceMode: false }),
  useVoiceSessionStore: (select: (state: unknown) => unknown) => select({ sessions: {} }),
}));
jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: (select: (state: unknown) => unknown) => select({ activeSessions: {}, getActivityState: () => ({ isRunActive: false }) }),
}));
jest.mock('../../../stores/attachmentStore', () => ({
  normalizePendingAttachments: () => [],
  useAttachmentStore: (select: (state: unknown) => unknown) => select({ attachments: {} }),
}));
for (const dependency of [
  '../voice/VoiceSessionStatus', '../voice/VoiceWaveButton', '../shared/AttachmentPill',
  '../shared/ChatAttachmentControls', '../shared/ProviderSelectorChips', '../shared/TodoListDialog',
]) {
  jest.doMock(dependency, () => new Proxy({}, { get: () => () => null }));
}
const { ChatInputPanel } = require('../shared/ChatInputPanel');

function Composer({ phrases }: { phrases: Array<{ phrase: string; tags?: string[] }> }) {
  const { examplePhrases } = useChatDialogExamplePhrases({ resolvedAgent: { examplePhrases: phrases } });
  return <ChatInputPanel sessionId="test-session" showUnsafeWarning={false} followUpMessage="" onMessageChange={() => {}} onSendClick={() => {}} followUpDisabled={false} suggestions={{ examplePhrases }} />;
}

beforeEach(() => {
  jest.useFakeTimers();
  window.matchMedia = jest.fn().mockReturnValue({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() });
});
afterEach(() => { jest.useRealTimers(); });

it('rotates every configured phrase into the real mounted composer regardless of tags', () => {
  const { container, rerender } = render(<Composer phrases={[
    { phrase: 'Hero request', tags: ['hero'] },
    { phrase: 'Proactive request', tags: ['proactive'] },
    { phrase: 'Builder request', tags: ['builder'] },
  ]} />);
  const placeholder = () => container.querySelector('[contenteditable]')?.getAttribute('data-placeholder');
  expect(placeholder()).toBe('Hero request');
  act(() => { jest.advanceTimersByTime(8000); });
  expect(placeholder()).toBe('Proactive request');
  act(() => { jest.advanceTimersByTime(8000); });
  expect(placeholder()).toBe('Builder request');
  rerender(<Composer phrases={[]} />);
  expect(placeholder()).toBe('Aa');
});
