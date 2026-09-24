import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { ExecuteToolsBatchIcons } from './ExecuteToolsBatchIcons';

describe('ExecuteToolsBatchIcons', () => {
  it('renders glyphs dark against the white avatar without changing backend icons', () => {
    const markup = renderToStaticMarkup(
      createElement(ExecuteToolsBatchIcons, {
        items: [
          {
            key: 'glyph',
            presentation: {
              glyph: createElement('svg', { 'data-testid': 'glyph', className: 'text-white' }),
              icon: null,
            },
          },
          { key: 'icon', presentation: { glyph: null, icon: '👀' } },
        ],
        totalCount: 2,
      })
    );

    expect(markup).toContain('data-testid="glyph" class="text-white" style="color:#0a0a0a"');
    expect(markup).toContain('👀');
  });
});
