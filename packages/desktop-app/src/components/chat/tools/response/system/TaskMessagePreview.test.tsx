import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';

import { enrichTaskAssignmentSnapshot } from '../../../../../utils/taskAssignmentSignature';
import { addTaskAssignmentEntries } from '../../../text/taskAssignmentTimeline';
import { fingerprintToolRecord } from '../../../text/toolTimelineFingerprint';
import { TaskMessagePreview } from './TaskMessagePreview';

jest.mock('../../../../../utils/remoteScopedNavigation', () => ({
  navigateToRemoteScopedChatSession: jest.fn(),
}));
jest.mock('../../../../employeeChatLinkNavigation', () => ({
  navigateEmployeeChatLink: jest.fn(),
}));
jest.mock('../../../utils/toolPreview', () => ({
  resolveToolPreviewMetadata: (tool: any) => tool.metadata ?? tool.result?._meta ?? {},
}));
const meta = {
  taskMessage: {
    senderName: 'Mike',
    destinationLabel: 'Agle (AGLI-21)',
    message: 'Please review.\nThanks.',
  },
  navigation: {
    kind: 'chat',
    path: '/employees/device/chats/review',
    deviceId: 'device',
    agentId: 'agle',
    sessionId: 'review',
  },
};
const tool = (id: string, timestamp = 2000) =>
  ({
    id,
    toolName: 'p1_chat',
    arguments: { action: 'send_message' },
    timestamp: new Date(timestamp),
    result: 'queued',
    metadata: meta,
  }) as any;

it('renders a message bubble with sender, public ticket, body, and scoped navigation', () => {
  const { container } = render(<TaskMessagePreview args={{}} _meta={meta} />);
  expect(container.textContent).toContain('Mike says to Agle (AGLI-21):');
  expect(container.textContent).toContain('Please review.\nThanks.');
  expect(container.querySelector('.lucide-message-circle')).toBeInTheDocument();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/employees/device/chats/review');
  fireEvent.click(screen.getByRole('link'));
  expect(
    require('../../../../../utils/remoteScopedNavigation').navigateToRemoteScopedChatSession
  ).toHaveBeenCalledWith('review', {
    agentId: 'agle',
    deviceId: 'device',
    mode: 'text',
  });
});
it('renders failure honestly and never enables an invalid destination', () => {
  const { rerender } = render(<TaskMessagePreview args={{}} _meta={meta} isError />);
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.getByText(/couldn't message/)).toBeVisible();
  rerender(
    <TaskMessagePreview
      args={{}}
      _meta={{ ...meta, navigation: { ...meta.navigation, path: '/other' } }}
    />
  );
  expect(screen.queryByRole('link')).toBeNull();
});
it('inserts separate messages chronologically and deduplicates only the same execution', () => {
  const later = {
    type: 'message',
    timestamp: new Date(4000),
    data: { content: 'Done' },
  } as any;
  const first = tool('first'),
    second = tool('second', 3000);
  const entries = addTaskAssignmentEntries([later], [first, first, second]);
  expect(entries.map(entry => entry.type)).toEqual(['task-message', 'task-message', 'message']);
  expect(entries.map(entry => entry.data)).toEqual([first, second, later.data]);
  expect(
    addTaskAssignmentEntries([], [{ ...first, metadata: {}, result: 'denied', isError: true }])
  ).toEqual([]);
});
it('hydrates a late receipt without overwriting the completed result or missing a cache update', () => {
  const before = { ...tool('first'), metadata: {}, result: 'completed' };
  const fingerprint = fingerprintToolRecord(before);
  const hydrated = enrichTaskAssignmentSnapshot(before, {
    ...tool('first'),
    result: 'pending',
  });
  expect(hydrated.result).toBe('completed');
  expect(hydrated.metadata).toMatchObject(meta);
  expect(fingerprintToolRecord(hydrated)).not.toBe(fingerprint);
});
