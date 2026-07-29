import { describe, expect, it, jest } from '@jest/globals';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { FileViewResponse } from './index';

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: () => '/assets/example.ts',
  SecureImage: ({ src, alt, className }: { src?: string; alt?: string; className?: string }) =>
    createElement('img', { src, alt: alt ?? '', className }),
}));

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) => key,
  }),
}));

jest.mock('./Model3DPreview', () => ({
  Model3DPreview: () => null,
}));

describe('FileViewResponse', () => {
  it('renders the exact viewed text when persisted metadata only contains file details', () => {
    const markup = renderToStaticMarkup(
      createElement(FileViewResponse, {
        args: { action: 'view', file_path: '/tmp/example.ts' },
        result: 'const viewedContent = true;',
        _meta: {
          action: 'view',
          filePath: '/tmp/example.ts',
          contentLength: 27,
        },
      })
    );

    expect(markup).toContain('const viewedContent = true;');
    expect(markup).toContain('class="min-w-0 space-y-2 text-foreground"');
    expect(markup).toContain('w-full min-w-0 overflow-auto');
    expect(markup).not.toContain('space-y-2 rounded-lg border');
  });

  it('renders an asset preview from the canonical path argument', () => {
    const markup = renderToStaticMarkup(
      createElement(FileViewResponse, {
        args: { action: 'view', path: '/tmp/example.png' },
        result: { success: true },
        sessionId: 'session-123',
      })
    );

    expect(markup).toContain('<img');
    expect(markup).toContain('/assets/example.ts');
  });
});
