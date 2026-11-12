/** @jest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useRecentConversationsScroll } from './useRecentConversationsScroll';

let height = 500;
let contentHeight = 5000;
let resize: () => void;
const load = jest.fn();
function List({ search = false, enabled = true, revision = 50 }) {
  const ref = useRecentConversationsScroll(enabled && !search, load, revision);
  return search ? <span>Search</span> : <div ref={ref} data-testid="list" />;
}

describe('recent chat scroll pagination', () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    jest.useFakeTimers();
    load.mockReset();
    height = 500;
    contentHeight = 5000;
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => height });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => contentHeight });
    global.ResizeObserver = class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as any;
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    jest.useRealTimers();
    delete (HTMLElement.prototype as any).clientHeight;
    delete (HTMLElement.prototype as any).scrollHeight;
    delete (global as any).ResizeObserver;
  });
  const render = (props: React.ComponentProps<typeof List> = {}) => act(() => root.render(<List {...props} />));
  const settle = () => act(() => jest.advanceTimersByTime(100));
  const scroll = (node: HTMLElement, top: number) => {
    node.scrollTop = top;
    act(() => node.dispatchEvent(new Event('scroll')));
    settle();
  };
  it('prefetches two viewports before the end without waiting for visible rows', () => {
    render();
    settle();
    expect(load).not.toHaveBeenCalled();
    scroll(container.firstChild as HTMLElement, 3500);
    expect(load).toHaveBeenCalledWith(true);
  });
  it('reattaches pagination after search replaces the list node', () => {
    render();
    settle();
    const oldNode = container.firstChild as HTMLElement;
    render({ search: true });
    render();
    settle();
    expect(container.firstChild).not.toBe(oldNode);
    scroll(oldNode, 4500);
    expect(load).not.toHaveBeenCalled();
    scroll(container.firstChild as HTMLElement, 4500);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('continues filling when the cursor advances even if visible row count stays unchanged', () => {
    contentHeight = 400;
    render();
    settle();
    expect(load).toHaveBeenCalledTimes(1);
    render({ revision: 100 });
    settle();
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('checks again after the list viewport grows', () => {
    contentHeight = 2200;
    render();
    settle();
    expect(load).not.toHaveBeenCalled();
    height = 800;
    act(() => resize());
    expect(load).toHaveBeenCalledWith(false);
  });
  it('does not fetch while disabled, hidden, or after a pending scroll is unmounted', () => {
    contentHeight = 400;
    render({ enabled: false });
    settle();
    expect(load).not.toHaveBeenCalled();
    height = 0;
    render();
    settle();
    expect(load).not.toHaveBeenCalled();
    height = 500;
    const node = container.firstChild as HTMLElement;
    act(() => node.dispatchEvent(new Event('scroll')));
    render({ search: true });
    settle();
    expect(load).not.toHaveBeenCalled();
  });
});
