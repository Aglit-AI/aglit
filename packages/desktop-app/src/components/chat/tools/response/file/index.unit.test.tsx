import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { FileUpdateResponse, FileViewResponse } from './index';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: () => '/session-assets/agent/session/file-previews/proof.png',
  SecureImage: () => null,
}));

jest.mock('../../../shared/FilePreviewSurface', () => ({
  inferPreviewKind: () => 'image',
  FilePreviewSurface: ({ sourceUrl }: { sourceUrl: string }) => (
    <img data-testid="file-image-preview" src={sourceUrl} alt="Completion proof" />
  ),
}));

jest.mock('./Model3DPreview', () => ({
  Model3DPreview: () => null,
}));

describe('FileUpdateResponse', () => {
  it('uses the shared semantic diff surface for raw patch detail output', () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: /Users/admin/Projects/aglit-ai/packages/desktop-app/src/example.tsx',
      '@@',
      ' const unchanged = true;',
      '-const oldValue = "old";\u200b',
      '+const newValue = "new";\u0007',
      '*** End Patch',
    ].join('\n');

    const markup = renderToStaticMarkup(
      <FileUpdateResponse
        args={{ action: 'patch', patch }}
        result={{ success: true, linesModified: 2 }}
      />
    );

    expect(markup).toContain('.../desktop-app/src/example.tsx');
    expect(markup).not.toMatch(/Begin Patch|End Patch|Update File:/iu);
    expect(markup).toContain('flex min-w-0 flex-col gap-1 py-1 text-neutral-900');
    expect(markup).toContain('bg-card/70');
    expect(markup).toContain('bg-rose-100/95');
    expect(markup).toContain('bg-emerald-100/95');
    expect(markup).toContain('text-slate-950');
    expect(markup).not.toContain('text-sky-700');
    expect(markup).not.toContain('border-slate-800');
  });
});

describe('FileViewResponse', () => {
  it('renders image proof instead of the provider guidance text', () => {
    const markup = renderToStaticMarkup(
      <FileViewResponse
        args={{ action: 'view', path: '/tmp/completion-proof.png' }}
        result={{
          contentItems: [
            {
              type: 'text',
              text: 'Image file: /tmp/completion-proof.png (42 KB).',
            },
          ],
          mimeType: 'image/png',
        }}
        sessionId="session"
      />
    );

    expect(markup).toContain('data-testid="file-image-preview"');
    expect(markup).toContain('/session-assets/agent/session/file-previews/proof.png');
    expect(markup).not.toContain('Image file:');
  });

  it('still renders a path response when the file has no image or text preview', () => {
    const markup = renderToStaticMarkup(
      <FileViewResponse
        args={{
          action: 'view',
          path: '/Users/admin/Projects/aglit-ai/packages/desktop-app/src/example.ts',
        }}
        result={{ success: true }}
        sessionId="session"
      />
    );

    expect(markup).toContain('toolResponse.fileView');
    expect(markup).toContain('example.ts');
  });
});
