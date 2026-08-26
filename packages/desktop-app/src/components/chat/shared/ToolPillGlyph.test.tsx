import type { ReactElement } from 'react';

import { resolveCoreToolPillGlyph } from './ToolPillGlyph';

describe('resolveCoreToolPillGlyph', () => {
  it('returns null for browser tools so website favicons can render', () => {
    expect(resolveCoreToolPillGlyph('p1_browser')).toBeNull();
    expect(resolveCoreToolPillGlyph('p1_browser_click')).toBeNull();
  });

  it('still returns core glyphs for non-browser tools', () => {
    expect(resolveCoreToolPillGlyph('p1_terminal')).not.toBeNull();
    expect(resolveCoreToolPillGlyph('p1_file')).not.toBeNull();
    expect(resolveCoreToolPillGlyph('p1_desktop', undefined, 'view')).not.toBeNull();
  });

  it('renders literal target-platform marks for desktop tools', () => {
    const apple = resolveCoreToolPillGlyph(
      'p1_desktop',
      undefined,
      'view',
      'darwin'
    ) as ReactElement<{ platform: string }>;
    const windows = resolveCoreToolPillGlyph(
      'p1_desktop',
      undefined,
      'view',
      'win32'
    ) as ReactElement<{ platform: string }>;

    expect(apple.props.platform).toBe('apple');
    expect(windows.props.platform).toBe('windows');
  });

  it('returns null for photos tools so app/tool icons render through ToolPillIcon', () => {
    expect(resolveCoreToolPillGlyph('p1_photos')).toBeNull();
    expect(resolveCoreToolPillGlyph('mcp__myra__p1_photos')).toBeNull();
  });
});
