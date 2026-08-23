import { resolveCollapsedPreviewClickAction } from './useLiveStreamUIHelpers';

describe('resolveCollapsedPreviewClickAction', () => {
  it('opens a terminal dialog, file preview, or focuses the live target', () => {
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'browser-1',
        appId: 'com.google.Chrome',
        appName: 'Chrome',
      } as any)
    ).toBe('focus-target');
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'term-1',
        appId: 'terminal',
        appName: 'Terminal',
      } as any)
    ).toBe('open-terminal-dialog');
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'file-1',
        appId: 'file',
        appName: 'File',
      } as any)
    ).toBe('open-file-dialog');
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'session-file-activity:session-1',
        appId: 'file',
        appName: 'Files',
      } as any)
    ).toBe('open-file-dialog');
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'display-1',
        appId: 'desktop',
        appName: 'Desktop',
      } as any)
    ).toBe('open-desktop-fullscreen');
  });
});
