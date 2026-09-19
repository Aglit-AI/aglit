import fs from 'node:fs';
import path from 'node:path';

describe('secure media tab and scope recovery', () => {
  const source = fs.readFileSync(path.join(__dirname, 'SecureMedia.tsx'), 'utf8');
  const streamingMediaSource = source.slice(
    source.indexOf('// SecureVideo'),
    source.indexOf('// SecureSource')
  );

  it('revalidates images, videos, and audio after visibility and remote scope changes', () => {
    expect(source.match(/const isDocumentVisible = useDocumentVisibility\(\);/g)).toHaveLength(3);
    expect(source.match(/remoteScopeWorkspaceId/g)?.length).toBeGreaterThanOrEqual(6);
    expect(source.match(/remoteScopeDeviceId/g)?.length).toBeGreaterThanOrEqual(6);
    expect(source.match(/remoteScopeApiBasePath/g)?.length).toBeGreaterThanOrEqual(6);
  });

  it('preserves rendered media while hidden and avoids a data-state retry loop', () => {
    expect(source).toContain('if (!isDocumentVisible && lastGoodSrcRef.current)');
    expect(source).toContain(
      'setIsLoading(currentUrlRef.current !== resolvedSrc || !dataSrcRef.current);'
    );
    expect(streamingMediaSource).not.toContain('if (src === currentUrlRef.current && dataSrc)');
    expect(streamingMediaSource).not.toMatch(/\[\s*src,\s*onSignedUrlReady,\s*dataSrc,/);
    expect(streamingMediaSource).toContain('if (!loadRequested)');
    expect(streamingMediaSource).toContain("dataSrcRef.current?.startsWith('blob:')");
  });

  it('allows the first image request while hidden so background thumbnails can render', () => {
    expect(source).toContain('if (!isDocumentVisible && lastGoodSrcRef.current)');
    expect(source).not.toMatch(/if \(!isDocumentVisible\) \{[\s\S]{0,300}const resolveImageSource/);
  });

  it('canonicalizes persisted asset URIs before loading video and audio', () => {
    expect(
      source.match(/const resolvedSrc = resolveSecureMediaRequestUrl\(src\) \?\? src;/g)
    ).toHaveLength(4);
  });

  it('recovers a bearer-authenticated video when the direct media URL is rejected', () => {
    expect(streamingMediaSource).toContain('resolveWithAuthenticatedFetch');
    expect(streamingMediaSource).toContain('onError={event =>');
    expect(streamingMediaSource).toContain('preferObjectUrl: true');
    expect(source).toContain("currentSrc?.startsWith('blob:')");
    expect(source).toContain('URL.revokeObjectURL(currentSrc)');
  });

  it('streams session-asset videos before workspace token auth is ready', () => {
    expect(streamingMediaSource).toContain('canStreamSessionAssetVideo(resolvedSrc)');
    expect(streamingMediaSource).toMatch(
      /if \(!workspaceMediaAuthReady\)[\s\S]*canStreamSessionAssetVideo\(resolvedSrc\)[\s\S]*resolveWithAuthenticatedFetch\(resolvedSrc\)/
    );
  });
});
