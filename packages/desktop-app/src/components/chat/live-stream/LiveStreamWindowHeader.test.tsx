import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react';

import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) =>
      (
        ({
          'liveStream.windowHeader.hideFrames': 'Hide audit frames',
          'liveStream.windowHeader.showFrames': 'Show audit frames',
          'liveStream.windowHeader.focusWindow': 'Focus window',
          'liveStream.windowHeader.close': 'Close',
        }) as Record<string, string>
      )[key] ?? key,
  }),
}));

describe('LiveStreamWindowHeader', () => {
  it('renders the frame visibility toggle and does not show a running status dot', () => {
    const onToggleFramesVisible = jest.fn();
    const { container } = render(
      <LiveStreamWindowHeader
        title="Browser: Example"
        status="running"
        framesVisible
        onToggleFramesVisible={onToggleFramesVisible}
      />
    );

    fireEvent.click(screen.getByLabelText('Hide audit frames'));

    expect(onToggleFramesVisible).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.bg-green-500')).toBeNull();
  });

  it('updates the toggle label when frames are hidden', () => {
    render(
      <LiveStreamWindowHeader
        title="Browser: Example"
        status="running"
        framesVisible={false}
        onToggleFramesVisible={() => {}}
      />
    );

    expect(screen.getByLabelText('Show audit frames')).toBeTruthy();
  });
});
