import { render } from '@testing-library/react';

import { ExecuteToolsBatchIcons } from './ExecuteToolsBatchIcons';

describe('ExecuteToolsBatchIcons', () => {
  it('renders glyphs dark against the white avatar without changing backend icons', () => {
    const { container, getByText } = render(
      <ExecuteToolsBatchIcons
        items={[
          {
            key: 'glyph',
            presentation: { glyph: <svg data-testid="glyph" className="text-white" />, icon: null },
          },
          { key: 'icon', presentation: { glyph: null, icon: '👀' } },
        ]}
        totalCount={2}
      />
    );

    expect(container.querySelector('[data-testid="glyph"]')).toHaveStyle({ color: '#0a0a0a' });
    expect(getByText('👀')).toBeTruthy();
  });
});
