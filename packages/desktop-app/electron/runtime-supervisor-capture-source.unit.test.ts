import { selectEnumeratedDesktopCaptureSource } from './runtime-supervisor-capture-source';

const source = (id: string, displayId: string): Electron.DesktopCapturerSource =>
  ({
    id,
    name: id,
    display_id: displayId,
    thumbnail: null,
    appIcon: null,
  }) as unknown as Electron.DesktopCapturerSource;

describe('runtime supervisor desktop capture selection', () => {
  const first = source('screen:0:0', '69733248');
  const second = source('screen:1:0', '72459011');

  it('returns the actual enumerated source for a display id', () => {
    expect(
      selectEnumeratedDesktopCaptureSource([first, second], {
        displayId: 72459011,
        streamId: 'display-2',
      })
    ).toBe(second);
  });

  it('falls back to the display index encoded in the stream id', () => {
    expect(
      selectEnumeratedDesktopCaptureSource([first, second], {
        displayId: null,
        streamId: 'display-2',
      })
    ).toBe(second);
  });

  it('returns null when Electron enumerates no screens', () => {
    expect(
      selectEnumeratedDesktopCaptureSource([], {
        displayId: null,
        streamId: 'display-1',
      })
    ).toBeNull();
  });
});
