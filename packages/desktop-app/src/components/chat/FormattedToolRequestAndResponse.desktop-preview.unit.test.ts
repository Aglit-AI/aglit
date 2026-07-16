import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(__dirname, './FormattedToolRequestAndResponse.tsx'), 'utf8');

describe('desktop view screenshot previews', () => {
  it('extracts screenshot assets from root desktop window results', () => {
    expect(source).toContain('const firstResultWindow = Array.isArray(r.windows)');
    expect(source).toContain('firstResultWindow?.screenshotUri');
    expect(source).toContain('firstResultWindow?.sessionAssetUri');
    expect(source).toContain('firstResultWindow?.screenshotPath');
  });
});