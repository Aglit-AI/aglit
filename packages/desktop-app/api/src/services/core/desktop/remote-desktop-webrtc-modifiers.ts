export type WebRtcKeyModifiers = {
  shift?: boolean;
  control?: boolean;
  option?: boolean;
  command?: boolean;
};

export const normalizeWindowsWebRtcModifiers = (
  modifiers?: WebRtcKeyModifiers
): WebRtcKeyModifiers | undefined => {
  if (modifiers?.command !== true) {
    return modifiers;
  }
  return {
    ...modifiers,
    control: true,
    command: false,
  };
};
