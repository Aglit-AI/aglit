import type { ReactElement } from 'react';

import { Hourglass, UserRound } from 'lucide-react';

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

  it('uses a person glyph for employee tools', () => {
    const glyph = resolveCoreToolPillGlyph('p1_employee') as ReactElement;
    expect(glyph.type).toBe(UserRound);
  });

  it('uses an hourglass for wait tools', () => {
    expect((resolveCoreToolPillGlyph('p1_wait') as ReactElement).type).toBe(Hourglass);
    expect((resolveCoreToolPillGlyph('p1_system_wait') as ReactElement).type).toBe(Hourglass);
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
