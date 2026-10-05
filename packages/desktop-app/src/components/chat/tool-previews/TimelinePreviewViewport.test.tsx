import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import { TimelinePreviewViewport } from './TimelinePreviewViewport';

jest.mock('../ToolDetailDialog', () => ({
  ToolDetailDialog: ({
    execution,
    onClose,
  }: {
    execution: ToolExecutionRecord;
    onClose: () => void;
  }) => (
    <div role="dialog">
      {execution.id}
      <button onClick={onClose}>Close</button>
    </div>
  ),
}));

it('keeps each thumbnail the same height and opens the exact current execution once', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const open = jest.fn();
  const parentClick = jest.fn();
  const nestedClick = jest.fn();
  const first = { id: 'file-read' } as ToolExecutionRecord;
  const second = { id: 'terminal' } as ToolExecutionRecord;
  const render = (execution: ToolExecutionRecord, content: string) =>
    root.render(
      <div onClick={parentClick}>
        <TimelinePreviewViewport execution={execution} onOpen={open}>
          <button onClick={nestedClick}>{content}</button>
        </TimelinePreviewViewport>
      </div>
    );
  try {
    await act(async () => render(first, 'short'));
    const thumbnail = host.querySelector<HTMLElement>('[data-timeline-tool-preview-card]')!;
    expect(thumbnail.style.height).toBe('144px');
    expect(thumbnail.querySelector('[inert]')?.getAttribute('aria-hidden')).toBe('true');
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.disabled).toBe(false);
    await act(async () => trigger.click());
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenLastCalledWith(first);
    expect(parentClick).not.toHaveBeenCalled();
    expect(nestedClick).not.toHaveBeenCalled();
    await act(async () => render(second, 'output\n'.repeat(100)));
    expect(thumbnail.style.height).toBe('144px');
    await act(async () => trigger.click());
    expect(open).toHaveBeenLastCalledWith(second);
  } finally {
    await act(async () => root.unmount());
  }
});

it('opens and closes a larger dialog even without a parent detail handler', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <TimelinePreviewViewport execution={{ id: 'browser-proof' } as ToolExecutionRecord}>
          <img alt="Browser proof" />
        </TimelinePreviewViewport>
      )
    );
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click()
    );
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('browser-proof');
    await act(async () => host.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
