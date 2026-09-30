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
  it.each([false, true])(
    'renders MCP Markdown text alongside file metadata (serialized=%s)',
    serialized => {
      const result = {
        content: [{ type: 'text', text: '# Saved Markdown preview\nExact viewed contents' }],
        _meta: { filePath: '/tmp/preview.md', action: 'file_view', contentLength: 46 },
      };
      const markup = renderToStaticMarkup(
        <FileViewResponse
          args={{ action: 'view', path: '/tmp/preview.md' }}
          result={serialized ? JSON.stringify(result) : result}
          _meta={result._meta}
          sessionId="session"
        />
      );
      expect(markup).toContain('Saved Markdown preview');
      expect(markup).toContain('Exact viewed contents');
      expect(markup).not.toContain('data-testid="file-image-preview"');
      expect(markup).not.toContain('contentLength');
    }
  );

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

  it('shows one compact heading and a readable text preview', () => {
    const markup = renderToStaticMarkup(
      <FileViewResponse
        args={{ action: 'view', file_path: '/tmp/49281-signer-documentation.md' }}
        result={{ success: true, content: 'participant Direct as Direct HTTP/2 client' }}
        sessionId="session"
      />
    );

    expect(markup.match(/data-tool-preview-header-title/g)).toHaveLength(1);
    expect(markup).not.toContain('<span>toolResponse.fileView</span>');
    expect(markup).toContain('49281-signer-documentation.md');
    expect(markup).toContain('participant Direct as Direct HTTP/2 client');
    expect(markup).toContain('data-code-preview="true"');
  });
});
