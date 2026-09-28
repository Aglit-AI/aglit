import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { FileTextPreview } from '../shared/FileTextPreview';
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

describe('FileTextPreview', () => {
  it('uses the same text component as notification capture for Files output', () => {
    const markup = renderToStaticMarkup(
      <FileTextPreview
        filePath="/tmp/review.txt"
        content="Review summary\nStatus: Ready"
        readLabel="Read file"
      />
    );

    expect(markup).toContain('data-file-text-preview');
    expect(markup).toContain('review.txt');
    expect(markup).toContain('Review summary');
    expect(markup).toContain('Status: Ready');
    expect(markup).toContain('bg-neutral-50');
    expect(markup).toContain('text-neutral-900');
    expect(markup).not.toContain('text-slate-100');
  });

  it('uses the same Files component for logs and code files', () => {
    const logMarkup = renderToStaticMarkup(
      <FileTextPreview
        filePath="/tmp/notification.log"
        content="Delivery accepted"
        readLabel="Read file"
      />
    );
    const markup = renderToStaticMarkup(
      <FileTextPreview
        filePath="/tmp/example.ts"
        content="const ok = true;"
        readLabel="Read file"
      />
    );

    expect(logMarkup).toContain('data-file-text-preview');
    expect(logMarkup).toContain('notification.log');
    expect(logMarkup).toContain('Delivery accepted');
    expect(markup).toContain('data-file-text-preview');
    expect(markup).toContain('example.ts');
  });
});
