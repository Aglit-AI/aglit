import fs from 'node:fs';
import path from 'node:path';

describe('expandable secure media', () => {
  const source = fs.readFileSync(path.join(__dirname, 'ExpandableSecureMedia.tsx'), 'utf8');

  it('opens image and video assets in a large authenticated dialog', () => {
    expect(source).toContain('className="h-[96vh] !max-w-[96vw]"');
    expect(source).toMatch(/kind === 'video'[\s\S]*?<SecureVideo[\s\S]*?controls[\s\S]*?autoPlay/);
    expect(source).toMatch(/<SecureImage[\s\S]*?loading="eager"/);
  });

  it('prevents media clicks from opening the parent reasoning timeline', () => {
    expect(source).toContain('data-prevent-assistant-dialog');
    expect(source.match(/event\.stopPropagation\(\)/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
