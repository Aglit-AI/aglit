import { describe, expect, it, jest } from '@jest/globals';
import { renderToStaticMarkup } from 'react-dom/server.node';

import {
  extractPatchFilePath,
  sanitizeDiffDisplayText,
  sanitizePatchDiffText,
  SplitDiffPreview,
} from './SplitDiffPreview';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

describe('SplitDiffPreview patch sanitization', () => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: /Users/admin/Projects/aglit-ai/packages/desktop-app/src/example.tsx',
    '@@',
    ' const unchanged = true;',
    '-const oldValue = "old";\u200b',
    '+const newValue = "new";\u0007',
    '*** End Patch',
  ].join('\n');

  it('extracts a clean file path from the patch header', () => {
    expect(extractPatchFilePath(patch)).toBe(
      '/Users/admin/Projects/aglit-ai/packages/desktop-app/src/example.tsx'
    );
  });

  it('removes protocol markers and invisible characters from display text', () => {
    const sanitized = sanitizePatchDiffText(patch);
    expect(sanitized).not.toContain('Begin Patch');
    expect(sanitized).not.toContain('End Patch');
    expect(sanitized).not.toContain('Update File:');
    expect(sanitized).not.toContain('\u200b');
    expect(sanitized).not.toContain('\u0007');
    expect(sanitizeDiffDisplayText('visible\ufeff text')).toBe('visible text');
  });

  it('renders only the readable diff rows with high-contrast change text', () => {
    const markup = renderToStaticMarkup(<SplitDiffPreview diffText={patch} />);

    expect(markup).not.toMatch(/Begin Patch/iu);
    expect(markup).not.toMatch(/End Patch/iu);
    expect(markup).not.toMatch(/Update File:/iu);
    expect(markup).toContain('bg-card/70');
    expect(markup).toContain('bg-rose-100/95');
    expect(markup).toContain('bg-emerald-100/95');
    expect(markup).toContain('text-slate-950');
    expect(markup).toContain('const unchanged = true;');
    expect(markup).toContain('const oldValue = &quot;old&quot;;');
    expect(markup).toContain('const newValue = &quot;new&quot;;');
  });

  it('omits unified file headers while retaining header-like source lines inside hunks', () => {
    const diff = [
      'diff --git a/example.txt b/example.txt',
      'index 1234567..abcdef0 100644',
      '--- a/example.txt',
      '+++ b/example.txt',
      '@@ -1 +1 @@',
      '--- old content',
      '+++ new content',
      '--- /dev/null',
      '+++ another.txt',
      '@@ -0,0 +1 @@',
      '+new file content',
    ].join('\n');
    const markup = renderToStaticMarkup(<SplitDiffPreview diffText={diff} />);

    expect(markup).not.toContain('example.txt');
    expect(markup).not.toContain('/dev/null');
    expect(markup).not.toContain('another.txt');
    expect(markup).not.toContain('1234567');
    expect(markup).toContain('-- old content');
    expect(markup).toContain('++ new content');
    expect(markup).toContain('new file content');
  });
});
