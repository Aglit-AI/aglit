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

  it('uses the shared file glyph instead of an app icon for file tools', () => {
    const { container } = render(
      <ToolIcon
        presentation={{
          rawToolName: 'p1_file',
          glyph: null,
          icon: 'data:image/svg+xml;base64,unused',
        }}
      />
    );

    expect(container.querySelector('.lucide-file')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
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

  it('normalizes backend presentation data without a caller adapter', () => {
    const { container } = render(
      <ToolIcon
        toolPresentation={{
          resolvedToolId: 'p1_file',
          appIcon: 'data:image/svg+xml;base64,unused',
        }}
      />
    );

    expect(container.querySelector('.lucide-file')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });
});
