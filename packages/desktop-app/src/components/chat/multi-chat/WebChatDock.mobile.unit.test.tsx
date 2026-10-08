import { render } from '@testing-library/react';
import { WebChatDock, chat, mockDock, resetWebChatDockTestState } from './WebChatDock.test-fixtures';
import { miniChatIdentityKey } from '../../../stores/webChatDockStore';

describe('small-screen full-size chat presentation', () => {
  const originalWidth = window.innerWidth;
  afterEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth }); });
  it.each([393, 720])('never overlays a floating dock at width %s, even for an explicit chat reveal', width => {
    resetWebChatDockTestState();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    mockDock.mockChatRevealRequest = { identityKey: miniChatIdentityKey(chat) };
    const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    expect(view.queryByRole('region', { name: 'Open chats' })).toBeNull();
    expect(mockDock.mockAutoLaunchCount).toBe(0);
  });
});
