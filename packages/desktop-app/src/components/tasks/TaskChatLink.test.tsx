import { fireEvent, render, screen } from '@testing-library/react';

import { navigateEmployeeChatLink } from '../employeeChatLinkNavigation';
import { TaskChatLink, resolveTaskChatHref } from './TaskChatLink';

jest.mock('../employeeChatLinkNavigation', () => ({ navigateEmployeeChatLink: jest.fn() }));

it('uses only an explicit existing chat target and preserves workspace identity', () => {
  expect(
    resolveTaskChatHref({
      chatTarget: { deviceId: 'device', sessionId: 'chat', workspaceId: 'workspace' },
    })
  ).toBe('/employees/device/chats/chat?workspaceId=workspace');
  expect(resolveTaskChatHref({ id: 'task', chatSessionId: 'chat', agentId: 'agent' })).toBeNull();
  expect(resolveTaskChatHref({ chatTarget: { sessionId: 'chat' } })).toBeNull();
});

it('renders an honest label without a target instead of a broken task route', () => {
  render(<TaskChatLink task={{ id: 'task' }}>AGLI-21</TaskChatLink>);
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.getByText('AGLI-21').getAttribute('title')).toBe('No existing task chat available');
});

it('delegates navigation to the shared existing-chat handler without bubbling', () => {
  const parentClick = jest.fn();
  render(
    <div onClick={parentClick}>
      <TaskChatLink task={{ chatTarget: { deviceId: 'device', sessionId: 'chat' } }}>
        AGLI-21
      </TaskChatLink>
    </div>
  );
  fireEvent.click(screen.getByRole('link'), { ctrlKey: true });
  expect(navigateEmployeeChatLink).toHaveBeenCalledWith(
    '/employees/device/chats/chat',
    expect.objectContaining({ ctrlKey: true })
  );
  expect(parentClick).not.toHaveBeenCalled();
});
