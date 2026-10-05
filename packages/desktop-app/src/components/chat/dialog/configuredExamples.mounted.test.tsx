import React from 'react';

import { act, fireEvent, render, screen } from '@testing-library/react';

import { useChatDialogExamplePhrases } from './useChatDialogExamplePhrases';

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }), {
  virtual: true,
});
jest.mock('../../../utils/debugFlags', () => ({
  ENABLE_QUEUE_BUTTON_DEBUG_LOGS: false,
}));
jest.mock('../../../analytics', () => ({
  __esModule: true,
  default: { trackEvent: jest.fn() },
}));
jest.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ error: jest.fn() }),
}));
jest.mock('../../../stores/voiceSessionStore', () => ({
  useVoiceSession: () => ({ recordingState: 'idle', isVoiceMode: false }),
  useVoiceSessionStore: (select: (state: unknown) => unknown) => select({ sessions: {} }),
}));
jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: (select: (state: unknown) => unknown) =>
    select({
      activeSessions: {},
      getActivityState: () => ({ isRunActive: false }),
    }),
}));
jest.mock('../../../stores/attachmentStore', () => ({
  normalizePendingAttachments: () => [],
  useAttachmentStore: (select: (state: unknown) => unknown) => select({ attachments: {} }),
}));
for (const dependency of [
  '../voice/VoiceWaveButton',
  '../shared/AttachmentPill',
  '../shared/ChatAttachmentControls',
  '../shared/ProviderSelectorChips',
  '../shared/TodoListDialog',
]) {
  jest.doMock(dependency, () => new Proxy({}, { get: () => () => null }));
}
const { ChatInputPanel } = require('../shared/ChatInputPanel');

function Composer({
  phrases,
  awaitingUserMessage = false,
  followUpSuggestions = [],
  prewarmSuggestions = [],
  learnedSuggestions = [],
  message = '',
  placeholder,
  onSuggestionClick = () => {},
}: {
  phrases: Array<{ phrase: string; tags?: string[] }>;
  awaitingUserMessage?: boolean;
  followUpSuggestions?: string[];
  prewarmSuggestions?: string[];
  learnedSuggestions?: string[];
  message?: string;
  placeholder?: string;
  onSuggestionClick?: (value: string) => void;
}) {
  const { examplePhrases } = useChatDialogExamplePhrases({
    resolvedAgent: { examplePhrases: phrases },
  });
  return (
    <ChatInputPanel
      sessionId="test-session"
      showUnsafeWarning={false}
      followUpMessage={message}
      placeholder={placeholder}
      onMessageChange={() => {}}
      onSendClick={() => {}}
      followUpDisabled={false}
      suggestions={{
        examplePhrases,
        awaitingUserMessage,
        followUpSuggestions,
        prewarmSuggestions,
        learnedSuggestions,
        onSuggestionClick,
      }}
    />
  );
}

beforeEach(() => {
  jest.useFakeTimers();
  window.matchMedia = jest.fn().mockReturnValue({
    matches: false,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  });
});
afterEach(() => {
  jest.useRealTimers();
});

it.each([false, true])(
  'uses a follow-up prompt without generic chips when awaitingUserMessage=%s',
  awaitingUserMessage => {
    const { container, rerender } = render(
      <Composer
        awaitingUserMessage={awaitingUserMessage}
        phrases={[
          { phrase: 'Hero request', tags: ['hero'] },
          { phrase: 'Proactive request', tags: ['proactive'] },
          { phrase: 'Builder request', tags: ['builder'] },
        ]}
      />
    );
    const placeholder = () =>
      container.querySelector('[contenteditable]')?.getAttribute('data-placeholder');
    expect(placeholder()).toBe('Ask a follow-up question…');
    expect(
      screen.queryByRole('button', {
        name: /Hero request|Proactive request|Builder request/,
      })
    ).toBeNull();
    act(() => {
      jest.advanceTimersByTime(24000);
    });
    expect(placeholder()).toBe('Ask a follow-up question…');
    rerender(<Composer phrases={[]} />);
    expect(placeholder()).toBe('Ask a follow-up question…');
  }
);

it('preserves contextual follow-ups and their click behavior', () => {
  const onSuggestionClick = jest.fn();
  render(
    <Composer
      phrases={[{ phrase: 'Generic request' }]}
      followUpSuggestions={['  Review the result  ', 'review the result']}
      onSuggestionClick={onSuggestionClick}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: '"Review the result"' }));
  expect(onSuggestionClick).toHaveBeenCalledWith('Review the result');
  expect(screen.queryByRole('button', { name: /Generic request/ })).toBeNull();
});

it.each(['prewarmSuggestions', 'learnedSuggestions'] as const)(
  'preserves %s when awaiting input',
  source => {
    render(
      <Composer
        phrases={[{ phrase: 'Generic request' }]}
        awaitingUserMessage
        {...{ [source]: ['Continue this task'] }}
      />
    );
    expect(screen.getByRole('button', { name: '"Continue this task"' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Generic request/ })).toBeNull();
  }
);

it('preserves explicit placeholders and drafts', () => {
  const { container } = render(
    <Composer
      phrases={[{ phrase: 'Generic request' }]}
      awaitingUserMessage
      placeholder="Reply to Allen"
      message="My saved draft"
    />
  );
  const input = container.querySelector('[contenteditable]');
  expect(input?.getAttribute('data-placeholder')).toBe('Reply to Allen');
  expect(input?.textContent).toBe('My saved draft');
});
