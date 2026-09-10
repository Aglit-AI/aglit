import { fireEvent, render, screen } from '@testing-library/react';

import { ChatCard } from './ChatCard';

describe('chat card activation', () => {
  it('opens reasoning for thought-card clicks and keyboard activation only', () => {
    const open = jest.fn();
    const { rerender } = render(
      <ChatCard kind="thought" onOpenReasoning={open}>
        Thought text
      </ChatCard>
    );
    fireEvent.click(screen.getByRole('button'));
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' });
    expect(open).toHaveBeenCalledTimes(2);
    rerender(
      <ChatCard kind="speech" onOpenReasoning={open}>
        Spoken update
      </ChatCard>
    );
    fireEvent.click(screen.getByText('Spoken update'));
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('leaves nested controls and selected text alone', () => {
    const open = jest.fn();
    render(
      <ChatCard kind="thought" onOpenReasoning={open}>
        <span>Selected thought</span>
        <button>Tool details</button>
      </ChatCard>
    );
    fireEvent.click(screen.getByText('Tool details'));
    fireEvent.keyDown(screen.getByText('Tool details'), { key: 'Enter' });
    expect(open).not.toHaveBeenCalled();
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(screen.getByText('Selected thought'));
    selection.removeAllRanges();
    selection.addRange(range);
    try {
      fireEvent.click(screen.getByText('Selected thought'));
      expect(open).not.toHaveBeenCalled();
    } finally {
      selection.removeAllRanges();
    }
  });
});
