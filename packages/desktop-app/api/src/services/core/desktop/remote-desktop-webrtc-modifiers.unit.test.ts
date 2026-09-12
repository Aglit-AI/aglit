import { normalizeWindowsWebRtcModifiers } from './remote-desktop-webrtc-modifiers';

describe('normalizeWindowsWebRtcModifiers', () => {
  it('maps Mac Command chords to Windows Control chords', () => {
    expect(normalizeWindowsWebRtcModifiers({ command: true })).toEqual({
      command: false,
      control: true,
    });
  });

  it('preserves other modifiers while translating Command', () => {
    expect(normalizeWindowsWebRtcModifiers({ command: true, shift: true })).toEqual({
      command: false,
      control: true,
      shift: true,
    });
  });

  it('leaves native Windows modifier input unchanged', () => {
    const modifiers = { control: true, option: true };
    expect(normalizeWindowsWebRtcModifiers(modifiers)).toBe(modifiers);
  });
});
