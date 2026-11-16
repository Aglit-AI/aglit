import { fireEvent, render, screen } from '@testing-library/react';

import { retryTransientModuleLoad } from '../../../config/stale-chunk-recovery';
import { UniversalChatDock } from './UniversalChatDock';

const mockDockLoad = jest.fn();
const mockChats = [{ sessionId: 'chat-1', employeeId: 'employee-1', deviceId: 'device-1' }];
const mockScopeKey = 'account-1';

jest.mock('../../../api/customer-host-transport', () => ({
  isCustomerHostGuestView: () => false,
}));
jest.mock('../../../hooks/useOpenedChatLayout', () => ({ useOpenedChatLayout: () => false }));
jest.mock('../../../hooks/useRestoredDockChats', () => ({
  useRestoredDockChatState: () => ({ authorizedChatKeys: null, restoring: false, retry: jest.fn() }),
}));
jest.mock('../../../stores/remoteRouteStore', () => ({
  useRemoteRouteStore: (select: (state: { view: string }) => unknown) => select({ view: 'new-chat' }),
}));
jest.mock('../../../stores/webChatDockStore', () => ({
  filterUniversalDockChats: () => mockChats,
  miniChatIdentityKey: (chat: { sessionId: string }) => chat.sessionId,
  useWebChatDockStore: (select: (state: { chats: typeof mockChats; accountScopeKey: string }) => unknown) =>
    select({ chats: mockChats, accountScopeKey: mockScopeKey }),
}));
jest.mock('./miniChatNavigation', () => ({ closeMiniChat: jest.fn(), expandMiniChat: jest.fn() }));
jest.mock('./WebChatDock', () => {
  mockDockLoad();
  return { WebChatDock: () => <div>Restored chat</div> };
});

afterEach(() => jest.restoreAllMocks());

test('a failed dock load leaves the composer usable and retries in place', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const fetchFailure = () => { throw new TypeError('Failed to fetch dynamically imported module'); };
  mockDockLoad.mockImplementationOnce(fetchFailure).mockImplementationOnce(fetchFailure);

  render(
    <>
      <textarea aria-label="Message composer" defaultValue="An unsent draft" />
      <UniversalChatDock accountScopeKey={mockScopeKey} />
    </>
  );

  const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message composer' });
  expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toBeTruthy();
  expect(mockDockLoad).toHaveBeenCalledTimes(2);
  expect(composer.value).toBe('An unsent draft');
  expect(composer.disabled).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Restored chat')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Message composer' })).toBe(composer);
});

test('a module evaluation error is reported without retrying it', async () => {
  const error = new ReferenceError('An initializer is missing');
  const load = jest.fn().mockRejectedValue(error);
  await expect(retryTransientModuleLoad(load)).rejects.toBe(error);
  expect(load).toHaveBeenCalledTimes(1);
});
