import { describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react';

import { FileViewRequest } from './index';

const mockResolveSessionAssetSrc = jest.fn();

jest.mock('../../../../../utils/sessionAssetUtils', () => ({
  resolveSessionAssetSrc: (...args: unknown[]) => mockResolveSessionAssetSrc(...args),
}));

jest.mock('../../../../shared/SecureMedia', () => ({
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
  });

  it('does not render preview when resolver returns a raw host URL', () => {
    mockResolveSessionAssetSrc.mockReturnValue('http://localhost:5173/Users/allen/Pictures/test.jpeg');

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
    mockResolveSessionAssetSrc.mockReturnValue('http://localhost:5173/C:/Users/allen/Pictures/test.jpeg');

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

    const { container } = render(
      <FileViewRequest
        args={{
          action: 'view',
          file_path:
            '/Users/allen/Library/Application Support/data.full-response.json',
        }}
        agentId="root-agent"
        sessionId="session-123"
      />
    );

    const frame = container.querySelector('iframe');
    if (!frame) {
      throw new Error('Expected text preview iframe to render');
    }
    expect(frame.getAttribute('src')).toContain('/session-assets/root-agent/session-123/');
  });

  it('renders markdown previews with white-on-dark inversion and no forced bg class', () => {
    mockResolveSessionAssetSrc.mockReturnValue(
      '/session-assets/root-agent/session-123/host-file?path=%2FUsers%2Fallen%2FProjects%2Faglit-ai%2FREADME.md'
    );

    const { container } = render(
      <FileViewRequest
        args={{
          action: 'view',
          file_path: '/Users/allen/Projects/aglit-ai/README.md',
        }}
        agentId="root-agent"
        sessionId="session-123"
      />
    );

    const frame = container.querySelector('iframe');
    if (!frame) {
      throw new Error('Expected markdown preview iframe to render');
    }
    expect(frame.getAttribute('src')).toContain('/session-assets/root-agent/session-123/');
    expect(frame.parentElement?.className).not.toContain('bg-black');
    expect(frame.className).toContain('invert');
  });
});
