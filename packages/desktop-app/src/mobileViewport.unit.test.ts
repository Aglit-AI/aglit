import fs from 'node:fs';
import path from 'node:path';

describe('mobile document viewport', () => {
  const indexHtml = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');

  it('lets iOS paint the remote app through the device safe areas', () => {
    const viewportMeta = indexHtml.match(
      /<meta\s+name=["']viewport["']\s+content=["']([^"']+)["']\s*\/?>/i
    );

    expect(viewportMeta?.[1]).toContain('width=device-width');
    expect(viewportMeta?.[1]).toContain('initial-scale=1.0');
    expect(viewportMeta?.[1]).toContain('viewport-fit=cover');
  });
});
