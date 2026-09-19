import fs from 'node:fs';
import path from 'node:path';

describe('visible file preview hydration', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, './useVisibleFilePreviewExecution.ts'),
    'utf8'
  );

  it('hydrates omitted file-view results as well as file mutations', () => {
    expect(source).toContain("toolName === 'p1_file_view'");
    expect(source).toContain("toolName === 'p1_file_read'");
    expect(source).toContain("action === 'view'");
    expect(source).toContain("action === 'read'");
  });
});
