import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import { TimelineToolTransition } from './TimelineToolTransition';
import { useTimelineEntryMotion } from './useTimelineEntryMotion';

jest.mock('../FormattedToolRequestAndResponse', () => ({
  FormattedToolRequestAndResponse: ({ execution }: { execution: ToolExecutionRecord }) => (
    <button>{execution.id}</button>
  ),
}));
jest.mock('../toolIdentifiers', () => ({
  resolveToolExecutionKey: (tool: ToolExecutionRecord) => tool.id,
}));
jest.mock('../tool-previews/TimelineToolPreviewContext', () => ({
  TimelineToolPreviewProvider: ({ children }: { children: React.ReactNode }) => children,
}));

it('retains the outgoing tool DOM during replacement, disables it, and removes it after the fade', async () => {
  jest.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (id: string) =>
    root.render(
      <TimelineToolTransition execution={{ id } as ToolExecutionRecord} sessionId="chat" />
    );
  try {
    await act(async () => render('first'));
    const first = host.querySelector('button');
    await act(async () => render('second'));
    expect(host.querySelector('[data-timeline-tool-frame="outgoing"] button')).toBe(first);
    expect(host.querySelector('[data-timeline-tool-frame="outgoing"]')?.hasAttribute('inert')).toBe(
      true
    );
    expect(host.querySelector('[data-timeline-tool-frame="current"]')?.textContent).toBe('second');
    await act(async () => {
      jest.advanceTimersByTime(90);
      render('third');
    });
    expect(host.textContent).toBe('secondthird');
    await act(async () => jest.advanceTimersByTime(180));
    expect(host.textContent).toBe('third');
  } finally {
    await act(async () => root.unmount());
    jest.useRealTimers();
  }
});

it('animates append only, leaves loaded/prepended history still, and respects reduced motion', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  let reduced = false;
  const previousAnimate = HTMLElement.prototype.animate;
  const previousMatchMedia = window.matchMedia;
  const animate = jest.fn(
    () => ({ cancel: jest.fn(), finished: Promise.resolve() }) as unknown as Animation
  );
  HTMLElement.prototype.animate = animate;
  window.matchMedia = jest.fn(() => ({ matches: reduced }) as MediaQueryList);
  function Rows({ keys, session = 'chat' }: { keys: string[]; session?: string }) {
    const ref = useRef<HTMLDivElement>(null);
    useTimelineEntryMotion(ref, session, keys);
    return (
      <div ref={ref}>
        {keys.map(key => (
          <div key={key} data-timeline-entry-key={key}>
            {key}
          </div>
        ))}
      </div>
    );
  }
  try {
    await act(async () => root.render(<Rows keys={['a', 'b']} />));
    expect(animate).not.toHaveBeenCalled();
    await act(async () => root.render(<Rows keys={['older', 'a', 'b']} />));
    expect(animate).not.toHaveBeenCalled();
    await act(async () => root.render(<Rows keys={['older', 'a', 'b', 'c']} />));
    expect(animate).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<Rows keys={['older', 'a', 'b', 'c']} />));
    expect(animate).toHaveBeenCalledTimes(1);
    reduced = true;
    await act(async () => root.render(<Rows keys={['older', 'a', 'b', 'c', 'd']} />));
    expect(animate).toHaveBeenCalledTimes(1);
    reduced = false;
    await act(async () => root.render(<Rows session="other" keys={['x', 'y']} />));
    expect(animate).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    HTMLElement.prototype.animate = previousAnimate;
    window.matchMedia = previousMatchMedia;
  }
});
