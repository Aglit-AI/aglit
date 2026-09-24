import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { FileViewResponse } from './index';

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
