import { describe, expect, it } from '@jest/globals';

import { getLanguageFromPath, resolveToolId, shortenPath } from './helpers';

describe('tool preview helpers', () => {
  it('maps file extensions to languages', () => {
    expect(getLanguageFromPath('src/App.tsx')).toBe('tsx');
    expect(getLanguageFromPath('README.md')).toBe('markdown');
    expect(getLanguageFromPath('Dockerfile')).toBe('dockerfile');
    expect(getLanguageFromPath('unknown.ext')).toBeNull();
  });

  it('shortens long paths for display', () => {
    expect(shortenPath('/Users/allen/Projects/aglit-ai/file.ts')).toBe(
      '.../Projects/aglit-ai/file.ts'
    );
    expect(shortenPath('/a/b')).toBe('/a/b');
    expect(shortenPath(null)).toBe('Unknown file');
  });

  it('prefers resolved tool ids from metadata', () => {
    const execution = {
      toolName: 'p1_system_wait',
      metadata: { resolvedToolId: 'p1_system_custom' },
    } as any;

    expect(resolveToolId(execution)).toBe('p1_system_custom');
  });
});
