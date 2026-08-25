/** @jest-environment jsdom */

import {
  chatPresentationTransitionName,
  desktopStreamTransitionName,
  runChatPresentationTransition,
} from './chatPresentationTransition';

describe('chat presentation transitions', () => {
  it('builds a stable CSS name from the routed session', () => {
    expect(chatPresentationTransitionName(' session:1 ')).toBe('aglit-chat-session-1');
    expect(desktopStreamTransitionName(' session:1 ')).toBe('aglit-stream-session-1');
  });

  it('uses the browser view transition while keeping the route update synchronous', async () => {
    let finish!: () => void;
    const finished = new Promise<void>(resolve => {
      finish = resolve;
    });
    const update = jest.fn();
    const startViewTransition = jest.fn((callback: () => void) => {
      callback();
      return { finished };
    });
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: startViewTransition,
    });

    runChatPresentationTransition(update);

    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement).toHaveClass('aglit-chat-view-transition');
    finish();
    await finished;
    await Promise.resolve();
    expect(document.documentElement).not.toHaveClass('aglit-chat-view-transition');
    delete (document as Document & { startViewTransition?: unknown }).startViewTransition;
  });

  it('cleans up an aborted transition without an unhandled rejection', async () => {
    const update = jest.fn();
    const finished = Promise.reject(new DOMException('Transition aborted', 'AbortError'));
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: (callback: () => void) => {
        callback();
        return { finished };
      },
    });

    runChatPresentationTransition(update);
    await finished.catch(() => undefined);
    await Promise.resolve();

    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement).not.toHaveClass('aglit-chat-view-transition');
    delete (document as Document & { startViewTransition?: unknown }).startViewTransition;
  });
});
