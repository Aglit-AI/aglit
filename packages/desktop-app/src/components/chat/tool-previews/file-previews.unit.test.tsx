import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { FileTextContent } from '../shared/FileTextPreview';
import { FileUpdatePreview } from './file-previews';

jest.mock('../tools/response/file/Model3DPreview', () => ({
  Model3DPreview: () => null,
}));

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

describe('FileUpdatePreview', () => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: /Users/admin/Projects/aglit-ai/packages/desktop-app/src/example.tsx',
    '@@',
    ' const unchanged = true;',
    '-const oldValue = "old";\u200b',
    '+const newValue = "new";\u0007',
    '*** End Patch',
  ].join('\n');

  it('renders a raw patch through the shared semantic diff surface', () => {
    const markup = renderToStaticMarkup(
      <FileUpdatePreview action="patch" filePath="Patch" content={patch} language="tsx" />
    );

    expect(markup.replace(/<[^>]*>/g, '')).toContain('.../desktop-app/src/example.tsx');
    expect(markup).not.toMatch(/Begin Patch|End Patch|Update File:/iu);
    expect(markup).toContain('bg-rose-100/95');
    expect(markup).toContain('bg-emerald-100/95');
    expect(markup).toContain('bg-card/70');
    expect(markup).toContain('text-slate-950');
    expect(markup).not.toContain('text-sky-400');
    expect(markup).not.toContain('border-slate-700');
  });
});

describe('FileTextContent', () => {
  it('uses the shared code preview surface for file text', () => {
    const markup = renderToStaticMarkup(<FileTextContent content="Review summary" />);
    expect(markup).toContain('Review summary');
    expect(markup).toContain('border-border/60');
  });
});
