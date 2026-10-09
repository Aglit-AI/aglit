import { act, fireEvent, render, screen } from '@testing-library/react';

import { RemoteChatLoadingState } from './RemoteChatLoadingState';

it('shows recovery after eight seconds and clears its timer on unmount', () => {
  jest.useFakeTimers();
  try {
    const retry = jest.fn();
    const view = render(<RemoteChatLoadingState onRetry={retry} />);
    expect(screen.getByRole('status').textContent).toContain('Opening your chat');
    expect(screen.queryByRole('button')).toBeNull();
    act(() => jest.advanceTimersByTime(8_000));
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading chat' }));
    expect(retry).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});
