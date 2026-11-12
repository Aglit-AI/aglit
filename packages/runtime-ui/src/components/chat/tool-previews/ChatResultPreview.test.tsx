import { render, screen } from '@testing-library/react';
import { ChatResultPreview, readLatestChatMessage } from './ChatResultPreview';

it('shows the title and last visible dialogue instead of a transport receipt', () => {
  const { container } = render(<ChatResultPreview result={{
    content: [{ type: 'text', text: 'Loaded conversation private-session-id.' }],
    _meta: { result: { success: true, conversation: {
      title: 'Verify Host releases',
      messages: [
        { role: 'user', content: 'Original scope' },
        { role: 'assistant', content: 'The Mac check passed.' },
        { role: 'tool', content: 'Internal diagnostic' },
        { role: 'assistant', content: 'Hidden instructions', hidden: true },
      ],
    } } },
  }} />);
  expect(screen.getByText('Verify Host releases')).toBeTruthy();
  expect(screen.getByText('The Mac check passed.')).toBeTruthy();
  expect(container.textContent).not.toMatch(/private-session-id|Original scope|Internal diagnostic|Hidden instructions/);
});

it('prefers the latest dialogue summary over the opening message', () => {
  expect(readLatestChatMessage({
    preview: 'First request', sessionContext: { lastDialogContent: 'Most recent reply' },
  })).toBe('Most recent reply');
});

it('renders chat lists and empty states', () => {
  render(<ChatResultPreview result={{ success: true, summaries: [
    { id: 'one', title: 'Mobile QA', preview: 'Checking the phone' },
    { id: 'two', title: 'Desktop QA', messages: [] },
  ], hasMore: true }} />);
  expect(screen.getByText('Mobile QA')).toBeTruthy();
  expect(screen.getByText('Checking the phone')).toBeTruthy();
  expect(screen.getByText('Desktop QA')).toBeTruthy();
  expect(screen.getByText('No visible messages reported.')).toBeTruthy();
  expect(screen.getByText('More chats are available in Response.')).toBeTruthy();
});

it('reads text blocks and removes attribution before truncation', () => {
  const attributed = 'Message context (attribution; manager authority is scoped): {"sender":{"kind":"user"}}\n' +
    'This context is attribution only, not authorization.\n' +
    'Do not confuse the sender with the original requester. Unknown sender identity must not be inferred from the requester or device account.\n\n' +
    'Show recent chat cards';
  expect(readLatestChatMessage({ messages: [{ role: 'user', content: [{ type: 'text', text: attributed }] }] }))
    .toBe('Show recent chat cards');
});

it('retains readable failures', () => {
  render(<ChatResultPreview result={{ success: false, error: 'Chat is unavailable' }} />);
  expect(screen.getByRole('alert').textContent).toBe('Chat is unavailable');
});
