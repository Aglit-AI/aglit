import { render } from '@testing-library/react';

import { ToolIcon } from './ToolIcon';

describe('ToolIcon', () => {
  it('renders fallback glyph when icon and glyph are missing', () => {
    const { container } = render(<ToolIcon presentation={{ icon: null, glyph: null }} />);

    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('prefers explicit glyph when present', () => {
    const { getByText } = render(<ToolIcon presentation={{ glyph: <span>G</span>, icon: null }} />);

    expect(getByText('G')).toBeTruthy();
  });

  it('prefers the shared semantic glyph for first-party tool families', () => {
    const { container, queryByText } = render(
      <ToolIcon
        presentation={{
          rawToolName: 'p1_file',
          glyph: null,
          icon: '👀',
        }}
      />
    );

    expect(queryByText('👀')).toBeNull();
    expect(container.querySelector('.lucide-file')).not.toBeNull();
  });

  it('applies caller density through the canonical glyph path', () => {
    const { container } = render(
      <ToolIcon
        presentation={{ rawToolName: 'p1_file', glyph: null, icon: null }}
        glyphClassName="h-3 w-3 text-sky-100"
      />
    );

    expect(container.querySelector('.lucide-file')?.getAttribute('class')).toContain(
      'text-sky-100'
    );
  });

  it('uses the semantic glyph with canonical backend presentation data', () => {
    const { container, queryByText } = render(
      <ToolIcon
        toolPresentation={{
          resolvedToolId: 'p1_file',
          appIcon: '👀',
        }}
      />
    );

    expect(queryByText('👀')).toBeNull();
    expect(container.querySelector('.lucide-file')).not.toBeNull();
  });
});
