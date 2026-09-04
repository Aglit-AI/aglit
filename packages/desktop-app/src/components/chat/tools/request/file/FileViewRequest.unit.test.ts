import { readFileSync } from 'fs';
import path from 'path';

import { describe, expect, it } from '@jest/globals';

const source = readFileSync(path.join(__dirname, 'index.tsx'), 'utf8');

const sliceExport = (name: string): string => {
  const start = source.indexOf(`export const ${name}`);
  const end = source.indexOf(`${name}.displayName`, start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
};

describe('File request previews', () => {
  it('uses the shared light request surface for file views', () => {
    const fileViewRequestSource = sliceExport('FileViewRequest');
    expect(source).toContain('function FileActionRequest');
    expect(source).toContain('flex min-w-0 flex-col gap-1 py-1 text-neutral-900');
    expect(source).toContain('truncate font-mono text-[11px] text-neutral-700');
    expect(fileViewRequestSource).toContain('Viewing file');
    expect(fileViewRequestSource).toContain('<FileActionRequest');
    expect(fileViewRequestSource).not.toContain('text-slate-300');
  });

  it('uses the shared light request surface for write, update, delete, and open', () => {
    for (const name of ['FileWriteRequest', 'FileUpdateRequest', 'FileDeleteRequest', 'FileOpenRequest']) {
      const previewSource = sliceExport(name);
      expect(previewSource).toContain('<FileActionRequest');
      expect(previewSource).not.toContain('bg-slate-900');
      expect(previewSource).not.toContain('text-slate-300');
    }
  });
});
