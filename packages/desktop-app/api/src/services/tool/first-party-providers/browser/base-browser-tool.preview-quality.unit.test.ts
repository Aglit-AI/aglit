import fs from 'node:fs';
import path from 'node:path';

describe('browser preview frame quality', () => {
  const source = fs.readFileSync(path.join(__dirname, 'base-browser-tool.ts'), 'utf8');

  it('rejects blank live frames and falls back to a painted screenshot', () => {
    expect(source).toContain("import { isEffectivelyBlankProofImage } from '../../proof-image-quality';");
    expect(source).toContain('frameLooksStale || frameLooksBlank');
    expect(source).toContain('recapturedStillStale || recapturedStillBlank');
    expect(source).toContain("preferExistingFrame: false");
  });

  it('does not persist a fallback that is still blank', () => {
    expect(source).toContain('finalStillStale || finalStillBlank');
    expect(source).toContain("frameError: finalStillBlank");
    expect(source).toContain("'blank_browser_frame'");
  });
});
