import {
  buildDesktopDisplayMediaSelection,
  createDisplayMediaReply,
  rejectDesktopDisplayMediaSelection,
  selectEnumeratedDesktopCaptureSource,
} from './runtime-supervisor-capture-source';

const source = (id: string, displayId: string): Electron.DesktopCapturerSource =>
  ({
    id,
    name: id,
    display_id: displayId,
    thumbnail: null,
    appIcon: null,
  }) as unknown as Electron.DesktopCapturerSource;

describe('runtime supervisor desktop capture selection', () => {
  it('does not retry a consumed Electron callback when rejection throws', () => {
    const error = new TypeError('Video was requested, but no video stream was provided');
    const callback = jest.fn(() => {
      throw error;
    });
    const onError = jest.fn();
    const reply = createDisplayMediaReply(callback, onError);
    expect(() => reply({})).not.toThrow();
    reply({});
    expect(callback).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(error);
  });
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

describe('display-media selection contract', () => {
  it('omits audio when granting a video-only source', () => {
    const selectedSource = source('screen:0:0', '1');

    expect(buildDesktopDisplayMediaSelection(selectedSource)).toEqual({ video: selectedSource });
    expect(buildDesktopDisplayMediaSelection(selectedSource)).not.toHaveProperty('audio');
  });

  it('returns an empty selection when rejecting capture', () => {
    expect(rejectDesktopDisplayMediaSelection()).toEqual({});
  });
});
