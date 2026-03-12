import { resolveCoreToolPillGlyph } from './ToolPillGlyph';

describe('resolveCoreToolPillGlyph', () => {
  it('returns null for browser tools so website favicons can render', () => {
    expect(resolveCoreToolPillGlyph('p1_browser')).toBeNull();
    expect(resolveCoreToolPillGlyph('p1_browser_click')).toBeNull();
  });

  it('still returns core glyphs for non-browser tools', () => {
    expect(resolveCoreToolPillGlyph('p1_terminal')).not.toBeNull();
  });
});
