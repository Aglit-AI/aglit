import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { Dialog } from './Dialog';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

describe('mobile dialog layout', () => {
  it('covers the screen, closes with Back, and absorbs the closing tap', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onClose = jest.fn();
    const behindClick = jest.fn();

    await act(async () => {
      root.render(
        <>
          <button onClick={behindClick}>Behind</button>
          <Dialog isOpen onClose={onClose} title="Recent details">
            <div>Dialog content</div>
          </Dialog>
        </>
      );
    });

    const dialog = document.querySelector('[data-dialog-layout]');
    expect(dialog?.getAttribute('data-dialog-layout')).toBe('compact-fullscreen');
    expect(dialog?.textContent).toContain('Recent details');
    const back = dialog?.querySelector<HTMLButtonElement>('button[aria-label="Back"]');
    expect(back).not.toBeNull();
    await act(async () => {
      back?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      back?.dispatchEvent(new Event('pointerup', { bubbles: true }));
      back?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(behindClick).not.toHaveBeenCalled();

    await act(async () => root.unmount());
    host.remove();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
  });
});
