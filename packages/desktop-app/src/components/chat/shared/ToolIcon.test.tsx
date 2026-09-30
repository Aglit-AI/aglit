import type { ToolExecutionRecord } from '@aglit-ai/types';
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

  it('prefers the backend presentation icon over a semantic fallback glyph', () => {
    const { container, queryByText } = render(
      <ToolIcon
        presentation={{
          rawToolName: 'p1_file',
          glyph: null,
          icon: '👀',
        }}
      />
    );

    expect(queryByText('👀')).not.toBeNull();
    expect(container.querySelector('.lucide-file')).toBeNull();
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

  it('uses the canonical backend app icon before the semantic fallback', () => {
    const { container, queryByText } = render(
      <ToolIcon
        toolPresentation={{
          resolvedToolId: 'p1_file',
          appIcon: '👀',
        }}
      />
    );

    expect(queryByText('👀')).not.toBeNull();
    expect(container.querySelector('.lucide-file')).toBeNull();
  });

  it('shows the wait hourglass even when the backend supplies a generic system icon', () => {
    const { container } = render(
      <ToolIcon
        presentation={{ rawToolName: 'p1_system_wait', glyph: null, icon: '/icons/system.svg' }}
      />
    );

    expect(container.querySelector('.lucide-hourglass')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it.each(['wait', 'respond_to_user'])(
    'uses the canonical system action %s when selecting its icon',
    action => {
      const { container } = render(
        <ToolIcon
          presentation={{
            rawToolName: 'p1_system',
            execution: {
              id: 'system-action',
              toolName: 'p1_system',
              arguments: { action },
              result: null,
              isError: false,
              timestamp: new Date(0),
              filePath: '',
              presentation: { resolvedToolId: 'p1_system', displayName: 'System' },
            } satisfies ToolExecutionRecord,
            glyph: null,
            icon: '/icons/system.svg',
          }}
          tone="dark"
        />
      );
      if (action === 'wait') {
        expect(container.querySelector('.lucide-hourglass')).toHaveStyle({ color: '#0a0a0a' });
        expect(container.querySelector('img')).toBeNull();
      } else {
        expect(container.querySelector('.lucide-hourglass')).toBeNull();
        expect(container.querySelector('img')).not.toBeNull();
      }
    }
  );

  it('enforces a dark semantic glyph with an inline color contract', () => {
    const { container } = render(
      <ToolIcon
        presentation={{ rawToolName: 'p1_file', glyph: null, icon: null }}
        glyphClassName="h-3.5 w-3.5 text-white"
        tone="dark"
      />
    );

    expect(container.querySelector('.lucide-file')).toHaveStyle({ color: '#0a0a0a' });
  });

  it('preserves the original colors of image icons in dark-tone pills', () => {
    const { container } = render(
      <ToolIcon presentation={{ glyph: null, icon: '/icons/file.svg' }} tone="dark" />
    );

    expect(container.querySelector('img')).not.toHaveStyle({ filter: 'brightness(0)' });
  });
});
