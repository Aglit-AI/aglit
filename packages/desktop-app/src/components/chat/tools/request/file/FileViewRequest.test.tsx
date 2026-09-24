import {
  fetchTextWithSignedHeaders,
  resolveSessionAssetSrc,
} from '@/components/shared/SecureMedia';

import { describe, expect, it, jest } from '@jest/globals';
import { render, screen, waitFor } from '@testing-library/react';

import { FileViewRequest } from './index';

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));

const mockResolveSessionAssetSrc = jest.mocked(resolveSessionAssetSrc);
const mockFetchTextWithSignedHeaders = jest.mocked(fetchTextWithSignedHeaders);

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: jest.fn(),
  fetchTextWithSignedHeaders: jest.fn(),
  SecureImage: ({ src, alt, className }: { src?: string; alt?: string; className?: string }) => (
    <img src={src} alt={alt ?? ''} className={className} />
  ),
  SecureVideo: ({ src, className }: { src?: string; className?: string }) => (
    <video src={src} className={className} />
  ),
  SecureAudio: ({ src, className }: { src?: string; className?: string }) => (
    <audio src={src} className={className} />
  ),
}));

describe('FileViewRequest image preview', () => {
  beforeEach(() => {
    mockResolveSessionAssetSrc.mockReset();
    mockFetchTextWithSignedHeaders.mockReset();
  });

  it('always shows a light request preview for source files', () => {
    mockResolveSessionAssetSrc.mockReturnValue(undefined);

    render(
      <FileViewRequest
        args={{
          action: 'view',
          file_path: '/tmp/foo.tsx',
        }}
      />
    );

    expect(screen.getByText('Viewing file')).toBeTruthy();
    expect(screen.getByText('/tmp/foo.tsx')).toBeTruthy();
  });

  it('does not render preview when resolver returns a raw host URL', () => {
    mockResolveSessionAssetSrc.mockReturnValue(
      'http://localhost:5173/Users/allen/Pictures/test.jpeg'
    );

    const { container } = render(
      <FileViewRequest
        args={{
          action: 'view',
          file_path: '/Users/allen/Pictures/test.jpeg',
        }}
      />
    );

    const image = container.querySelector('img');
    expect(image).toBeNull();
  });

  it('keeps session-assets preview URL when available', () => {
    mockResolveSessionAssetSrc.mockReturnValue(
      '/session-assets/root-agent/session-123/host-file?path=%2FUsers%2Fallen%2FPictures%2Ftest.jpeg'
    );

    const { container } = render(
      <FileViewRequest
        args={{
          action: 'view',
          file_path: '/Users/allen/Pictures/test.jpeg',
        }}
        agentId="root-agent"
        sessionId="session-123"
      />
    );

    const image = container.querySelector('img');
    if (!image) {
      throw new Error('Expected preview image to render');
    }
    expect(image.getAttribute('src')).toContain('/session-assets/root-agent/session-123/');
  });

  it('does not render preview for unresolved Windows absolute paths', () => {
    mockResolveSessionAssetSrc.mockReturnValue(
      'http://localhost:5173/C:/Users/allen/Pictures/test.jpeg'
    );

    const { container } = render(
      <FileViewRequest
        args={{
          action: 'view',
          file_path: 'C:\\Users\\allen\\Pictures\\test.jpeg',
        }}
      />
    );

    const image = container.querySelector('img');
    expect(image).toBeNull();
  });

  it('renders text previews for json files', async () => {
    mockResolveSessionAssetSrc.mockReturnValue(
      '/session-assets/root-agent/session-123/host-file?path=%2FUsers%2Fallen%2FLibrary%2FApplication%20Support%2Fdata.full-response.json'
    );
    mockFetchTextWithSignedHeaders.mockResolvedValue('{\n  "status": "ok"\n}');

    render(
      <FileViewRequest
        args={{
          action: 'view',
          file_path: '/Users/allen/Library/Application Support/data.full-response.json',
        }}
        agentId="root-agent"
        sessionId="session-123"
      />
    );

    await waitFor(() => {
      expect(screen.getByText('{\n  "status": "ok"\n}', { normalizer: text => text })).toBeTruthy();
    });
    expect(mockFetchTextWithSignedHeaders).toHaveBeenCalledWith(
      '/session-assets/root-agent/session-123/host-file?path=%2FUsers%2Fallen%2FLibrary%2FApplication%20Support%2Fdata.full-response.json'
    );
  });

  it('renders markdown previews as fetched text', async () => {
    mockResolveSessionAssetSrc.mockReturnValue(
      '/session-assets/root-agent/session-123/host-file?path=%2FUsers%2Fallen%2FProjects%2Faglit-ai%2FREADME.md'
    );
    mockFetchTextWithSignedHeaders.mockResolvedValue('# README');

    render(
      <FileViewRequest
        args={{
          action: 'view',
          file_path: '/Users/allen/Projects/aglit-ai/README.md',
        }}
        agentId="root-agent"
        sessionId="session-123"
      />
    );

    await waitFor(() => {
      expect(screen.getByText('# README')).toBeTruthy();
    });
    expect(mockFetchTextWithSignedHeaders).toHaveBeenCalledWith(
      '/session-assets/root-agent/session-123/host-file?path=%2FUsers%2Fallen%2FProjects%2Faglit-ai%2FREADME.md'
    );
  });
});
