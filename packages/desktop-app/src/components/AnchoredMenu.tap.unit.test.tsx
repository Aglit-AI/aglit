import { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { AnchoredMenu } from './AnchoredMenu';

describe('AnchoredMenu touch dismissal', () => {
  it('keeps the backdrop mounted until click so a tap cannot reach the page beneath it', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onClose = jest.fn();
    const anchorRef = createRef<HTMLButtonElement>();

    await act(async () => {
      root.render(
        <>
          <button ref={anchorRef}>Recent chats</button>
          <AnchoredMenu isOpen onClose={onClose} anchorRef={anchorRef}>
            <button>Conversation</button>
          </AnchoredMenu>
        </>
      );
    });

    const backdrop = Array.from(document.body.querySelectorAll('div')).find(
      element => element.style.zIndex === '100120'
    );
    expect(backdrop).toBeDefined();

    await act(async () => {
      backdrop?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      backdrop?.dispatchEvent(new Event('pointerup', { bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(backdrop?.isConnected).toBe(true);

    await act(async () => {
      backdrop?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    host.remove();
  });

  it('uses a full-screen page with Back on a phone viewport', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onClose = jest.fn();
    const anchorRef = createRef<HTMLButtonElement>();

    await act(async () => {
      root.render(
        <>
          <button ref={anchorRef}>Recent chats</button>
          <AnchoredMenu isOpen onClose={onClose} anchorRef={anchorRef} title="Recent chats">
            <button>Conversation</button>
          </AnchoredMenu>
        </>
      );
    });

    const surface = document.querySelector('[data-responsive-overlay="true"]');
    expect(surface?.className).toContain('h-full');
    const back = surface?.querySelector<HTMLButtonElement>('button[aria-label="Back"]');
    expect(back).not.toBeNull();
    await act(async () => {
      back?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    host.remove();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
  });
});
