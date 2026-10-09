import { act, createRef, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { describe, expect, it, jest } from '@jest/globals';

import { AnchoredMenu } from './AnchoredMenu';

describe('AnchoredMenu touch dismissal', () => {
  it('opens nested chat filters above Recent chats and dismisses only the filters', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    function RecentChats() {
      const chatsRef = useRef<HTMLButtonElement>(null);
      const filterRef = useRef<HTMLButtonElement>(null);
      const [filtersOpen, setFiltersOpen] = useState(false);
      const [status, setStatus] = useState('all');
      return (
        <>
          <button ref={chatsRef}>Chat</button>
          <AnchoredMenu isOpen onClose={() => undefined} anchorRef={chatsRef} zIndex={100140}>
            <button ref={filterRef} onClick={() => setFiltersOpen(true)}>
              Filter chats
            </button>
            <p>{status === 'all' ? 'All chats' : 'Active chats'}</p>
            <AnchoredMenu
              isOpen={filtersOpen}
              onClose={() => setFiltersOpen(false)}
              anchorRef={filterRef}
              mobilePresentation="popover"
              zIndex={100221}
            >
              <div role="dialog" aria-label="Chat filters">
                <select
                  aria-label="Status"
                  value={status}
                  onChange={event => setStatus(event.target.value)}
                >
                  <option value="all">All</option>
                  <option value="active">Active</option>
                </select>
              </div>
            </AnchoredMenu>
          </AnchoredMenu>
        </>
      );
    }
    try {
      await act(async () => root.render(<RecentChats />));
      const filterButton = Array.from(document.querySelectorAll('button')).find(
        button => button.textContent === 'Filter chats'
      )!;
      let anchorTop = 50;
      filterButton.getBoundingClientRect = () => ({
        left: 300, right: 332, top: anchorTop, bottom: anchorTop + 32,
        width: 32, height: 32, x: 300, y: anchorTop, toJSON: () => ({}),
      });
      await act(async () => filterButton.click());
      const dialog = document.querySelector('[aria-label="Chat filters"]')!;
      const backdrop = dialog.closest('div.fixed') as HTMLDivElement;
      expect(Number(backdrop.style.zIndex)).toBeGreaterThan(100200);
      const popover = dialog.closest('div.absolute') as HTMLDivElement;
      expect(popover.style.visibility).toBe('visible');
      expect(popover.style.top).toBe('90px');
      anchorTop = 150;
      await act(async () => window.dispatchEvent(new Event('scroll')));
      expect(popover.style.top).toBe('190px');
      const select = dialog.querySelector('select')!;
      await act(async () => {
        select.value = 'active';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(document.querySelector('p')?.textContent).toBe('Active chats');
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(document.querySelector('[aria-label="Chat filters"]')).toBeNull();
      expect(filterButton.isConnected).toBe(true);
      await act(async () => filterButton.click());
      const reopened = document.querySelector('[aria-label="Chat filters"]')!;
      await act(async () => (reopened.closest('div.fixed') as HTMLDivElement).click());
      expect(document.querySelector('[aria-label="Chat filters"]')).toBeNull();
      expect(filterButton.isConnected).toBe(true);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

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
