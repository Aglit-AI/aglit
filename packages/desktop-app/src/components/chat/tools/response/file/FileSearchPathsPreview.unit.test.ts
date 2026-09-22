import { readFileSync } from 'fs';
import path from 'path';

import { describe, expect, it } from '@jest/globals';

const sourcePath = path.join(__dirname, 'index.tsx');

const readFileSearchResponseSource = (): string => {
  const source = readFileSync(sourcePath, 'utf8');
  const start = source.indexOf('export const FileSearchResponse');
  const end = source.indexOf('FileSearchResponse.displayName', start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
};

describe('FileSearchPathsPreview', () => {
  it('keeps file search responses flat on the shared preview surface', () => {
    const fileSearchResponseSource = readFileSearchResponseSource();

    expect(fileSearchResponseSource).toContain('data-testid="file-search-response-card"');
    expect(fileSearchResponseSource).toContain('data-testid="file-search-result-list"');
    expect(fileSearchResponseSource).toContain('<File size={10}');
    expect(fileSearchResponseSource).toContain('+{matchCount - previewLines.length} more');
    expect(fileSearchResponseSource).toContain('<ToolPreviewHeader');
    expect(fileSearchResponseSource).toContain('text-black');
    expect(fileSearchResponseSource).not.toContain('rounded border');
    expect(fileSearchResponseSource).not.toContain('bg-white/55');
    expect(fileSearchResponseSource).not.toContain('bg-white/70');
    expect(fileSearchResponseSource).not.toContain('bg-slate-900');
    expect(fileSearchResponseSource).not.toContain('bg-slate-950');
  });
});
