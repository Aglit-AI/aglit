import { resolveToolPillStreamIcon } from './shared/toolPreviewStreamIcon';

describe('resolveToolPillStreamIcon', () => {
  it('prefers the live stream app icon over the generic preview icon', () => {
    expect(resolveToolPillStreamIcon({ appIcon: '/icons/terminal-app.png' }, '>_')).toBe(
      '/icons/terminal-app.png'
    );
  });

  it('keeps the preview icon when the stream has no app icon', () => {
    expect(resolveToolPillStreamIcon({ appIcon: null }, '>_')).toBe('>_');
  });
});
