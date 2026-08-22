import { describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react';

import { ToolTitle, formatToolPresentationCaption } from './ToolTitle';

describe('formatToolPresentationCaption', () => {
  it('joins backend tool name, action, and reason', () => {
    expect(
      formatToolPresentationCaption({
        displayName: 'Browser',
        operationLabel: 'Click',
        actionTitle: 'Click',
        label: 'Browser',
        reason: 'Accept the cookie banner',
      })
    ).toBe('Browser (Click) Accept the cookie banner');
  });
});

describe('ToolTitle', () => {
  it('renders action title without injecting an emoji prefix', () => {
    render(
      <ToolTitle
        presentation={{
          operationLabel: 'Wait',
          actionTitle: 'Wait For Message',
          label: 'System',
        }}
      />
    );

    expect(screen.getByText('Wait For Message')).toBeTruthy();
  });

  it('truncates labels using maxLength', () => {
    render(
      <ToolTitle
        presentation={{
          operationLabel: null,
          actionTitle: 'Ignored',
          label: 'Super Long Tool Label',
        }}
        maxLength={12}
      />
    );

    expect(screen.getByText('Super Lon...')).toBeTruthy();
  });

  it('keeps canonical todo labels and renders other actions progressively while pending', () => {
    const { rerender } = render(
      <ToolTitle
        presentation={{
          operationLabel: 'Add Todos',
          actionTitle: 'Add Todos',
          label: 'Todo',
        }}
        isPending
      />
    );

    expect(screen.getByText('Add Todos')).toBeTruthy();

    rerender(
      <ToolTitle
        presentation={{
          operationLabel: 'Search Content',
          actionTitle: 'Search Content',
          label: 'File',
        }}
        isPending
      />
    );

    expect(screen.getByText('Searching files…')).toBeTruthy();
  });

  it('defaults the pill title to the tool reason', () => {
    render(
      <ToolTitle
        presentation={{
          displayName: 'Desktop',
          operationLabel: 'View',
          actionTitle: 'View',
          label: 'Desktop',
          reason: 'Inspecting restored frame',
        }}
      />
    );

    expect(screen.getByText('Inspecting restored frame')).toBeTruthy();
  });

  it('never renders an empty title', () => {
    render(<ToolTitle presentation={{ operationLabel: null, actionTitle: '', label: '' }} />);

    expect(screen.getByText('Tool')).toBeTruthy();
  });
});
