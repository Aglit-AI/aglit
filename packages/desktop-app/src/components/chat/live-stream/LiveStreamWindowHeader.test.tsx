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

jest.mock('./LiveStreamDebugger', () => ({
  LiveStreamDebugButton: () => null,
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

  it('keeps dense title metadata on one horizontally scrollable row', () => {
    render(
      <LiveStreamWindowHeader
        title="Terminal: /Users/admin/Projects/aglit-ai/packages/desktop-app very long command"
        status="running"
        dense
      />
    );

    const titleRow = screen.getByText('Terminal').parentElement;

    expect(titleRow?.className).toContain('overflow-x-auto');
    expect(titleRow?.className).toContain('whitespace-nowrap');
    expect(
      screen.getByText('/Users/admin/Projects/aglit-ai/packages/desktop-app very long command')
        .className
    ).toContain('whitespace-nowrap');
  });
});
