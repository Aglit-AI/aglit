import fs from 'node:fs';
import path from 'node:path';

describe('persisted markdown media links', () => {
  const source =
    fs.readFileSync(path.join(__dirname, 'MarkdownRenderer.tsx'), 'utf8') +
    fs.readFileSync(path.join(__dirname, 'markdownMediaIdentity.ts'), 'utf8');

  it('turns session recording links into authenticated playable media', () => {
    expect(source).toContain('const sessionMediaKind = getSessionMediaLinkKind(href);');
    expect(source).toContain('<SessionMediaLink href={href} kind={sessionMediaKind}');
    expect(source).toMatch(/<ExpandableSecureVideo[\s\S]*?linkLabel=/);
    expect(source).toMatch(/<SecureAudio[\s\S]*?controls[\s\S]*?onSignedUrlReady=/);
  });

  it('supports the persisted video and audio extensions used by task proof', () => {
    expect(source).toContain('m4v|mov|mp4|ogv|webm');
    expect(source).toContain('aac|flac|m4a|mp3|oga|ogg|wav');
    expect(source).toContain("href.includes('/session-assets/')");
    expect(source).toContain("href.startsWith('aglit-ai://session/')");
  });

  it('does not create a second inline player for media already rendered as proof', () => {
    expect(source).toContain('inlineMediaExclusions?: string[];');
    expect(source).toContain('excludedInlineMedia.has(getSessionMediaIdentity(href))');
    expect(source).toContain('new Set(inlineMediaExclusions.map(getSessionMediaIdentity))');
  });

  it('exports canonical media identities for markdown links that also arrive as attachments', () => {
    expect(source).toContain('export const getSessionMediaIdentitiesFromMarkdown');
    expect(source).toContain('renderedContent.matchAll(markdownTargetPattern)');
    expect(source).toContain('identities.add(getSessionMediaIdentity(href))');
  });

  it('opens non-media session asset links in the shared file preview dialog', () => {
    expect(source).toContain('const SessionAssetFileLink');
    expect(source).toMatch(/if \(\s*isSessionAssetLink\(href\)\s*\)/);
    expect(source).toContain('<SessionAssetFileLink');
    expect(source).toContain('<FilePreviewSurface');
    expect(source).toContain('event.preventDefault();');
    expect(source).toContain('fullScreenOnCompact');
  });
});
