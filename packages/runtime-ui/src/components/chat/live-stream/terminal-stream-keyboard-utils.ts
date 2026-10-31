export const TERMINAL_FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `F${index + 1}`);

export const terminalModifierKeyRows = (platform: 'mac' | 'windows') => {
  if (platform === 'mac') {
    return [
      { key: 'escape', label: 'Esc' },
      { key: 'command', label: 'Cmd' },
      { key: 'option', label: 'Opt' },
      { key: 'control', label: 'Ctrl' },
      { key: 'shift', label: 'Shift' },
      { key: 'fn', label: 'fn' },
    ];
  }
  return [
    { key: 'escape', label: 'Esc' },
    { key: 'command', label: 'Win' },
    { key: 'alt', label: 'Alt' },
    { key: 'control', label: 'Ctrl' },
    { key: 'shift', label: 'Shift' },
    { key: 'fn', label: 'fn' },
  ];
};

export const isMacClient = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
};

export const isMobileLikeClient = (): boolean => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const userAgent = navigator.userAgent || '';
  const coarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  return /iPhone|iPad|iPod|Android/i.test(userAgent) || coarsePointer;
};

export const toTerminalControlChar = (value: string): string => {
  const upper = value.toUpperCase();
  if (!/^[A-Z]$/.test(upper)) return value;
  const code = upper.charCodeAt(0) - 64;
  return String.fromCharCode(code);
};

export const terminalFunctionKeySequence = (key: string): string | null => {
  const normalized = key.toUpperCase();
  const map: Record<string, string> = {
    F1: '\u001bOP',
    F2: '\u001bOQ',
    F3: '\u001bOR',
    F4: '\u001bOS',
    F5: '\u001b[15~',
    F6: '\u001b[17~',
    F7: '\u001b[18~',
    F8: '\u001b[19~',
    F9: '\u001b[20~',
    F10: '\u001b[21~',
    F11: '\u001b[23~',
    F12: '\u001b[24~',
  };
  return map[normalized] ?? null;
};
