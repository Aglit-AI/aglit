import { fireEvent, render, waitFor } from '@testing-library/react';

import { ChatHeaderStar } from './ChatHeaderStar';

const mockSetStarred = jest.fn();
const mockGetChat = jest.fn();
let mockChoices: Array<Record<string, unknown>> = [];
let mockReady = true;
let mockPending: string[] = [];
jest.mock('../../../hooks/useChatStars', () => ({
  chatStarIdentity: (ref: Record<string, unknown>) =>
    JSON.stringify([ref.deviceId, ref.agentId, ref.sessionId]),
  useChatStars: () => ({
    choices: mockChoices,
    ready: mockReady,
    pending: mockPending,
    setStarred: mockSetStarred,
  }),
}));
jest.mock('../../../api/runtime-api', () => ({
  getRuntimeAPI: () => ({ getChat: mockGetChat }),
}));
const ref = { deviceId: 'device', agentId: 'agle', sessionId: 'chat' };
beforeEach(() => {
  mockSetStarred.mockClear();
  mockGetChat.mockReset().mockResolvedValue({});
  mockChoices = [];
  mockReady = true;
  mockPending = [];
});

it('toggles the exact chat and updates from saved choices without bubbling to the header', () => {
  const restore = jest.fn();
  const { getByRole, rerender } = render(
    <div onClick={restore}>
      <ChatHeaderStar {...ref} title="Title" defaultStarred={false} />
    </div>
  );
  fireEvent.click(getByRole('button', { name: 'Star Title' }));
  expect(mockSetStarred).toHaveBeenCalledWith(ref, true);
  expect(restore).not.toHaveBeenCalled();
  mockChoices = [{ ...ref, starred: true }];
  rerender(<ChatHeaderStar {...ref} title="Title" defaultStarred={false} />);
  expect(getByRole('button', { name: 'Unstar Title' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(getByRole('button', { name: 'Unstar Title' }));
  expect(mockSetStarred).toHaveBeenLastCalledWith(ref, false);
});

it('uses default-starred metadata until an explicit user choice overrides it', () => {
  const { getByRole, rerender } = render(
    <ChatHeaderStar {...ref} title="Standup" defaultStarred />
  );
  expect(getByRole('button').getAttribute('aria-pressed')).toBe('true');
  mockChoices = [{ ...ref, starred: false }];
  rerender(<ChatHeaderStar {...ref} title="Standup" defaultStarred />);
  expect(getByRole('button').getAttribute('aria-pressed')).toBe('false');
});

it('requires a complete scope and disables clicks before preferences load', () => {
  const { queryByRole, getByRole, rerender } = render(
    <ChatHeaderStar agentId="agle" sessionId="chat" title="Title" />
  );
  expect(queryByRole('button')).toBeNull();
  mockReady = false;
  rerender(<ChatHeaderStar {...ref} title="Title" defaultStarred={false} />);
  expect((getByRole('button') as HTMLButtonElement).disabled).toBe(true);
});

it.each([true, false])(
  'hydrates the canonical conversation default %s and preserves user overrides',
  async defaultStarred => {
    mockGetChat.mockResolvedValue({
      success: true,
      conversation: { sessionContext: { defaultStarred } },
    });
    const { getByRole, rerender } = render(<ChatHeaderStar {...ref} title="Standup" />);
    await waitFor(() => expect((getByRole('button') as HTMLButtonElement).disabled).toBe(false));
    expect(mockGetChat).toHaveBeenCalledWith(
      ref.sessionId,
      ref.agentId,
      { includeMessages: false, includeToolExecutions: false },
      ref.deviceId
    );
    expect(getByRole('button').getAttribute('aria-pressed')).toBe(String(defaultStarred));
    fireEvent.click(getByRole('button'));
    expect(mockSetStarred).toHaveBeenLastCalledWith(ref, !defaultStarred);
    mockChoices = [{ ...ref, starred: !defaultStarred }];
    rerender(<ChatHeaderStar {...ref} title="Standup" />);
    expect(getByRole('button').getAttribute('aria-pressed')).toBe(String(!defaultStarred));
  }
);

it('keeps the star disabled when the canonical conversation is unavailable', async () => {
  mockGetChat.mockResolvedValue({ success: true, chat: { id: ref.sessionId } });
  const { getByRole } = render(<ChatHeaderStar {...ref} title="Title" />);
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
  expect((getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  expect(mockSetStarred).not.toHaveBeenCalled();
});
