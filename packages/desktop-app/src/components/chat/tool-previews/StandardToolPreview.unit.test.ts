import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { ToolPreviewPresentationProvider } from '../shared/ToolPreviewPresentation';
import { StandardToolPreview } from './StandardToolPreview';

describe('StandardToolPreview', () => {
  it('renders audited presentation metadata without inferring from tool arguments', () => {
    const markup = renderToStaticMarkup(
      createElement(
        ToolPreviewPresentationProvider,
        {
          presentation: {
            execution: null,
            rawToolName: 'p1_employee',
            displayName: 'Employees',
            operationLabel: 'Delegate work',
            actionTitle: 'Delegate work',
            label: 'Delegate work',
            icon: null,
            glyph: null,
            approvalRequest: null,
            reason: 'Assign the accessibility review',
          },
        },
        createElement(StandardToolPreview, {
          fallbackTitle: 'Internal fallback',
          summary: 'Assign the accessibility review',
        })
      )
    );

    expect(markup).toContain('Employees');
    expect(markup).toContain('Delegate work');
    expect(markup).toContain('Assign the accessibility review');
    expect(markup).not.toContain('Internal fallback');
    expect(markup.match(/Assign the accessibility review/g)).toHaveLength(1);
    expect(markup).toContain('data-tool-preview-header-detail');
    expect(markup).not.toContain('data-tool-preview-header-reason');
  });
});
