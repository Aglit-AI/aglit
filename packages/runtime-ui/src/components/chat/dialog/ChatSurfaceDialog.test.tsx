import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChatSurfaceDialog } from './ChatSurfaceDialog';

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));

afterEach(cleanup);

test.each([390, 1200])('stream dialog at %ipx has one heading and one working action', width => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
  const focus = jest.fn();
  const close = jest.fn();
  render(
    <ChatSurfaceDialog isOpen title="Source review" onClose={close}
      headerExtra={<button onClick={focus}>Focus target</button>}>
      <div>Terminal output</div>
    </ChatSurfaceDialog>
  );
  expect(screen.getAllByRole('heading', { name: 'Source review' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Focus target' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Focus target' }));
  expect(focus).toHaveBeenCalledTimes(1);
  if (width === 390) {
    expect(screen.getByRole('dialog').getAttribute('data-dialog-layout')).toBe('compact-fullscreen');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(close).toHaveBeenCalledTimes(1);
  }
});
