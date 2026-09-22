import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { AssistantReasoningDialog } from './AssistantReasoningDialog';

const timelineProps = jest.fn();

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../Dialog', () => ({
  Dialog: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) =>
    isOpen ? <div>{children}</div> : null,
}));

jest.mock('./AssistantReasoningTimeline', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    timelineProps(props);
    return <div>reasoning timeline</div>;
  },
}));

describe('AssistantReasoningDialog', () => {
  afterEach(() => {
    timelineProps.mockClear();
    document.body.innerHTML = '';
  });

  it('renders the full timeline without timer-driven row-limit changes', async () => {
    jest.useFakeTimers();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const messages = Array.from({ length: 80 }, (_, index) => ({
      id: `message-${index}`,
      role: 'assistant' as const,
      content: `Step ${index}`,
      timestamp: new Date(index * 1000),
    }));

    await act(async () => {
      root.render(
        <AssistantReasoningDialog
          isOpen
          messages={messages as any}
          onClose={jest.fn()}
          formatTimestamp={date => date.toISOString()}
        />
      );
    });

    expect(timelineProps).toHaveBeenCalledTimes(1);
    expect(timelineProps.mock.calls[0]?.[0]).not.toHaveProperty('maxRows');

    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });

    expect(timelineProps).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    jest.useRealTimers();
  });
});