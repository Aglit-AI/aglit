import { describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react';

import { ToolTitle } from './ToolTitle';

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
});
