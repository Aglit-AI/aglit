import { describe, expect, it } from '@jest/globals';
import { CircleCheck } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { ToolPreviewHeader } from './ToolPreviewHeader';

describe('ToolPreviewHeader', () => {
  it.each(['default', 'success', 'error', 'warning', 'info'] as const)(
    'keeps the %s header monochrome',
    tone => {
      const markup = renderToStaticMarkup(
        createElement(ToolPreviewHeader, {
          icon: createElement(CircleCheck),
          title: 'Page loaded',
          tone,
        })
      );

      expect(markup).toContain('text-neutral-950');
      expect(markup).not.toMatch(/text-(?:emerald|rose|amber|sky)-/);
    }
  );
});
