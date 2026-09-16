export type CdpTypingSegment = { type: 'text'; value: string } | { type: 'chord'; chord: string };

type CdpModifier = 'Alt' | 'Control' | 'Meta' | 'Shift';

type CdpKeyDefinition = {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
};

export type CdpDispatchKeyEventParams = {
  type: 'keyDown' | 'keyUp' | 'rawKeyDown' | 'char';
  key: string;
  code: string;
  text?: string;
  windowsVirtualKeyCode: number;
  nativeVirtualKeyCode: number;
  modifiers?: number;
  commands?: string[];
};

const PLAYWRIGHT_SPECIAL_KEYS: Record<string, string> = {
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  space: 'Space',
  spacebar: 'Space',
  backspace: 'Backspace',
  delete: 'Backspace',
  up: 'ArrowUp',
  arrowup: 'ArrowUp',
  down: 'ArrowDown',
  arrowdown: 'ArrowDown',
  left: 'ArrowLeft',
  arrowleft: 'ArrowLeft',
  right: 'ArrowRight',
  arrowright: 'ArrowRight',
};

const CDP_SPECIAL_KEYS: Record<string, CdpKeyDefinition> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  spacebar: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};

export class CdpBrowserAutomationService {
  private static resolvePrintableKeyDefinition(char: string): CdpKeyDefinition {
    if (/^[a-z]$/i.test(char)) {
      const upper = char.toUpperCase();
      return { key: char, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: char };
    }
    if (/^[0-9]$/.test(char)) {
      return { key: char, code: `Digit${char}`, keyCode: char.charCodeAt(0), text: char };
    }

    const punctuation: Record<string, { code: string; keyCode: number }> = {
      '`': { code: 'Backquote', keyCode: 192 },
      '~': { code: 'Backquote', keyCode: 192 },
      '-': { code: 'Minus', keyCode: 189 },
      _: { code: 'Minus', keyCode: 189 },
      '=': { code: 'Equal', keyCode: 187 },
      '+': { code: 'Equal', keyCode: 187 },
      '[': { code: 'BracketLeft', keyCode: 219 },
      '{': { code: 'BracketLeft', keyCode: 219 },
      ']': { code: 'BracketRight', keyCode: 221 },
      '}': { code: 'BracketRight', keyCode: 221 },
      '\\': { code: 'Backslash', keyCode: 220 },
      '|': { code: 'Backslash', keyCode: 220 },
      ';': { code: 'Semicolon', keyCode: 186 },
      ':': { code: 'Semicolon', keyCode: 186 },
      "'": { code: 'Quote', keyCode: 222 },
      '"': { code: 'Quote', keyCode: 222 },
      ',': { code: 'Comma', keyCode: 188 },
      '<': { code: 'Comma', keyCode: 188 },
      '.': { code: 'Period', keyCode: 190 },
      '>': { code: 'Period', keyCode: 190 },
      '/': { code: 'Slash', keyCode: 191 },
      '?': { code: 'Slash', keyCode: 191 },
      '!': { code: 'Digit1', keyCode: 49 },
      '@': { code: 'Digit2', keyCode: 50 },
      '#': { code: 'Digit3', keyCode: 51 },
      $: { code: 'Digit4', keyCode: 52 },
      '%': { code: 'Digit5', keyCode: 53 },
      '^': { code: 'Digit6', keyCode: 54 },
      '&': { code: 'Digit7', keyCode: 55 },
      '*': { code: 'Digit8', keyCode: 56 },
      '(': { code: 'Digit9', keyCode: 57 },
      ')': { code: 'Digit0', keyCode: 48 },
      ' ': { code: 'Space', keyCode: 32 },
    };
    const mapped = punctuation[char];
    return mapped
      ? { key: char, code: mapped.code, keyCode: mapped.keyCode, text: char }
      : { key: char, code: 'Unidentified', keyCode: 0, text: char };
  }

  private static normalizeModifier(part: string): CdpModifier | null {
    switch (part.trim().toLowerCase()) {
      case 'cmd':
      case 'command':
      case '⌘':
      case 'meta':
        return 'Meta';
      case 'ctrl':
      case 'control':
      case '⌃':
        return 'Control';
      case 'alt':
      case 'option':
      case '⌥':
        return 'Alt';
      case 'shift':
      case '⇧':
        return 'Shift';
      default:
        return null;
    }
  }

  static normalizeChordForPlaywright(token: string): string | null {
    const parts = token
      .split('+')
      .map(part => part.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      return null;
    }

    const modifiers: string[] = [];
    for (let i = 0; i < parts.length - 1; i++) {
      const normalizedModifier = this.normalizeModifier(parts[i]);
      if (normalizedModifier) {
        modifiers.push(normalizedModifier);
      }
    }

    const keyPart = parts[parts.length - 1];
    const normalizedKey = this.mapKeyToPlaywright(keyPart);
    if (!normalizedKey) {
      return null;
    }

    return [...modifiers, normalizedKey].join('+');
  }

  static normalizeChordForCdp(token: string): string | null {
    const parts = token
      .split('+')
      .map(part => part.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      return null;
    }

    const modifiers: string[] = [];
    for (let i = 0; i < parts.length - 1; i++) {
      const normalizedModifier = this.normalizeModifier(parts[i]);
      if (normalizedModifier) {
        modifiers.push(normalizedModifier);
      }
    }

    const keyPart = parts[parts.length - 1];
    const keyDefinition = this.resolveCdpKeyDefinition(keyPart);
    if (!keyDefinition) {
      return null;
    }

    return [...modifiers, keyDefinition.key].join('+');
  }

  static parseTypingSegments(
    text: string,
    options?: { normalizeChord?: (token: string) => string | null }
  ): CdpTypingSegment[] {
    const segments: CdpTypingSegment[] = [];
    const chordRegex = /<([^>]+)>/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = chordRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        segments.push({ type: 'text', value: text.slice(lastIndex, match.index) });
      }

      const normalizedChord = options?.normalizeChord?.(match[1]);
      if (normalizedChord) {
        segments.push({ type: 'chord', chord: normalizedChord });
      } else {
        segments.push({ type: 'text', value: `<${match[1]}>` });
      }

      lastIndex = chordRegex.lastIndex;
    }

    if (lastIndex < text.length) {
      segments.push({ type: 'text', value: text.slice(lastIndex) });
    }

    return segments;
  }

  static async runBufferedTypingSequence(options: {
    segments: CdpTypingSegment[];
    onTypeTextChunk: (textChunk: string) => Promise<void>;
    onPressKey: (key: string) => Promise<void>;
    processEscapeSequences?: (value: string) => string;
    pressEnter?: boolean;
    specialKeys?: string[];
    maxTextChunkLength?: number;
    throwIfCancelled?: () => void;
  }): Promise<void> {
    const {
      segments,
      onTypeTextChunk,
      onPressKey,
      processEscapeSequences,
      pressEnter = false,
      specialKeys = [],
      maxTextChunkLength = Number.POSITIVE_INFINITY,
      throwIfCancelled,
    } = options;

    let pendingTextBuffer = '';
    const flushPendingText = async (): Promise<void> => {
      if (!pendingTextBuffer) return;
      throwIfCancelled?.();
      await onTypeTextChunk(pendingTextBuffer);
      pendingTextBuffer = '';
    };

    for (const segment of segments) {
      throwIfCancelled?.();
      if (segment.type === 'text') {
        const processedText = processEscapeSequences
          ? processEscapeSequences(segment.value)
          : segment.value;

        for (const char of processedText) {
          throwIfCancelled?.();
          if (char === '\n' || char === '\r') {
            await flushPendingText();
            throwIfCancelled?.();
            await onPressKey('Enter');
          } else if (char === '\t') {
            await flushPendingText();
            throwIfCancelled?.();
            await onPressKey('Tab');
          } else {
            pendingTextBuffer += char;
            if (pendingTextBuffer.length >= maxTextChunkLength) {
              await flushPendingText();
            }
          }
        }
        continue;
      }

      await flushPendingText();
      throwIfCancelled?.();
      await onPressKey(segment.chord);
    }

    await flushPendingText();

    if (pressEnter) {
      throwIfCancelled?.();
      await onPressKey('Enter');
    }
    for (const key of specialKeys) {
      throwIfCancelled?.();
      await onPressKey(key);
    }
  }

  static async runCharacterTypingSequence(options: {
    text: string;
    onTypeCharacter: (char: string) => Promise<void>;
    onPressKey: (key: string) => Promise<void>;
    onAfterInputChar?: (char: string) => Promise<void>;
    pressEnter?: boolean;
    specialKeys?: string[];
    throwIfCancelled?: () => void;
  }): Promise<void> {
    const {
      text,
      onTypeCharacter,
      onPressKey,
      onAfterInputChar,
      pressEnter = false,
      specialKeys = [],
      throwIfCancelled,
    } = options;

    let previousWasCarriageReturn = false;
    for (const char of Array.from(text)) {
      throwIfCancelled?.();
      if (char === '\n' && previousWasCarriageReturn) {
        previousWasCarriageReturn = false;
        continue;
      }

      if (char === '\r' || char === '\n') {
        throwIfCancelled?.();
        await onPressKey('Enter');
        previousWasCarriageReturn = char === '\r';
        if (onAfterInputChar) await onAfterInputChar(char);
        continue;
      }

      previousWasCarriageReturn = false;
      if (char === '\t') {
        throwIfCancelled?.();
        await onPressKey('Tab');
        if (onAfterInputChar) await onAfterInputChar(char);
        continue;
      }

      throwIfCancelled?.();
      await onTypeCharacter(char);
      if (onAfterInputChar) await onAfterInputChar(char);
    }

    if (pressEnter) {
      throwIfCancelled?.();
      await onPressKey('Enter');
    }
    for (const key of specialKeys) {
      throwIfCancelled?.();
      await onPressKey(key);
    }
  }

  static async runCdpTypingSequence(options: {
    text: string;
    dispatchKeyEvent: (params: CdpDispatchKeyEventParams) => Promise<void>;
    dispatchText?: (textChunk: string) => Promise<void>;
    clearBeforeType?: boolean;
    pressEnter?: boolean;
    specialKeys?: string[];
    processEscapeSequences?: (value: string) => string;
    keyDelayMs?: number;
    keyDelayJitterMs?: number;
    random?: () => number;
    sleep?: (delayMs: number) => Promise<void>;
    throwIfCancelled?: () => void;
  }): Promise<void> {
    const {
      text,
      dispatchKeyEvent,
      dispatchText,
      clearBeforeType = false,
      pressEnter = false,
      specialKeys = [],
      processEscapeSequences,
      keyDelayMs = 0,
      keyDelayJitterMs = 0,
      random = Math.random,
      sleep = this.defaultSleep,
      throwIfCancelled,
    } = options;

    if (clearBeforeType) {
      throwIfCancelled?.();
      const selectAllChord = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';
      await this.pressKeyViaCdp(selectAllChord, dispatchKeyEvent);
      throwIfCancelled?.();
      await this.pressKeyViaCdp('Backspace', dispatchKeyEvent);
    }

    const segments = this.parseTypingSegments(text, {
      normalizeChord: token => this.normalizeChordForCdp(token),
    });

    await this.runBufferedTypingSequence({
      segments,
      processEscapeSequences,
      pressEnter,
      specialKeys,
      throwIfCancelled,
      maxTextChunkLength: dispatchText ? Number.POSITIVE_INFINITY : 1,
      onTypeTextChunk: async textChunk => {
        if (dispatchText) {
          throwIfCancelled?.();
          await dispatchText(textChunk);
          const interChunkDelayMs = this.resolveInterKeyDelayMs({
            keyDelayMs,
            keyDelayJitterMs,
            random,
          });
          if (interChunkDelayMs > 0) {
            throwIfCancelled?.();
            await sleep(interChunkDelayMs);
          }
          return;
        }
        await this.typeTextChunkViaCdp(textChunk, dispatchKeyEvent, {
          keyDelayMs,
          keyDelayJitterMs,
          random,
          sleep,
          throwIfCancelled,
        });
      },
      onPressKey: async key => {
        throwIfCancelled?.();
        await this.pressKeyViaCdp(key, dispatchKeyEvent);
      },
    });
  }

  private static mapKeyToPlaywright(input: string): string | null {
    const normalized = input.toLowerCase();
    if (PLAYWRIGHT_SPECIAL_KEYS[normalized]) {
      return PLAYWRIGHT_SPECIAL_KEYS[normalized];
    }

    return input.length === 1 ? input.toUpperCase() : null;
  }

  private static resolveCdpKeyDefinition(rawKey: string): CdpKeyDefinition | null {
    const normalized = rawKey.trim().toLowerCase();
    if (!normalized) {
      return null;
    }

    if (CDP_SPECIAL_KEYS[normalized]) {
      return CDP_SPECIAL_KEYS[normalized];
    }

    if (/^[a-z]$/.test(normalized)) {
      const upper = normalized.toUpperCase();
      return {
        key: upper,
        code: `Key${upper}`,
        keyCode: upper.charCodeAt(0),
        text: normalized,
      };
    }

    if (/^[0-9]$/.test(normalized)) {
      return {
        key: normalized,
        code: `Digit${normalized}`,
        keyCode: normalized.charCodeAt(0),
        text: normalized,
      };
    }

    if (/^f([1-9]|1[0-2])$/.test(normalized)) {
      const upper = normalized.toUpperCase();
      return {
        key: upper,
        code: upper,
        keyCode: 0,
      };
    }

    if (rawKey.length === 1) {
      const codePoint = rawKey.codePointAt(0);
      if (typeof codePoint !== 'number') {
        return null;
      }
      return {
        key: rawKey,
        code: 'Unidentified',
        keyCode: codePoint <= 65535 ? codePoint : 0,
        text: rawKey,
      };
    }

    return null;
  }

  private static getModifierMask(modifiers: CdpModifier[]): number {
    let mask = 0;
    for (const modifier of modifiers) {
      if (modifier === 'Alt') mask |= 1;
      if (modifier === 'Control') mask |= 2;
      if (modifier === 'Meta') mask |= 4;
      if (modifier === 'Shift') mask |= 8;
    }
    return mask;
  }

  private static async pressKeyViaCdp(
    keyOrChord: string,
    dispatchKeyEvent: (params: CdpDispatchKeyEventParams) => Promise<void>
  ): Promise<void> {
    const parts = keyOrChord
      .split('+')
      .map(part => part.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      return;
    }

    const modifierParts = parts.slice(0, -1);
    const keyPart = parts[parts.length - 1];
    const modifiers = modifierParts
      .map(part => this.normalizeModifier(part))
      .filter((value): value is CdpModifier => Boolean(value));
    const keyDef = this.resolveCdpKeyDefinition(keyPart);
    if (!keyDef) {
      throw new Error(`Unsupported CDP key/chord: ${keyOrChord}`);
    }

    const modifierMask = this.getModifierMask(modifiers);
    const shortcutKey = keyDef.key.toLowerCase();
    const editingCommand =
      shortcutKey === 'a' ? 'selectAll' : shortcutKey === 'v' ? 'paste' : undefined;
    // CDP key events need an explicit native editing command to produce a
    // clipboard paste event, just as Select All needs its native command.
    const editingCommands =
      editingCommand &&
      (modifiers.includes('Meta') || modifiers.includes('Control')) &&
      (editingCommand === 'selectAll' ||
        (!modifiers.includes('Alt') && !modifiers.includes('Shift')))
        ? [editingCommand]
        : undefined;
    await dispatchKeyEvent({
      type: 'rawKeyDown',
      key: keyDef.key,
      code: keyDef.code,
      windowsVirtualKeyCode: keyDef.keyCode,
      nativeVirtualKeyCode: keyDef.keyCode,
      modifiers: modifierMask || undefined,
      commands: editingCommands,
    });
    if (!modifierMask && keyDef.text) {
      await dispatchKeyEvent({
        type: 'char',
        key: keyDef.key,
        code: keyDef.code,
        text: keyDef.text,
        windowsVirtualKeyCode: keyDef.keyCode,
        nativeVirtualKeyCode: keyDef.keyCode,
      });
    }
    await dispatchKeyEvent({
      type: 'keyUp',
      key: keyDef.key,
      code: keyDef.code,
      windowsVirtualKeyCode: keyDef.keyCode,
      nativeVirtualKeyCode: keyDef.keyCode,
      modifiers: modifierMask || undefined,
    });
  }

  private static async typeTextChunkViaCdp(
    textChunk: string,
    dispatchKeyEvent: (params: CdpDispatchKeyEventParams) => Promise<void>,
    options?: {
      keyDelayMs?: number;
      keyDelayJitterMs?: number;
      random?: () => number;
      sleep?: (delayMs: number) => Promise<void>;
      throwIfCancelled?: () => void;
    }
  ): Promise<void> {
    const keyDelayMsValue = options?.keyDelayMs;
    const keyDelayMs =
      typeof keyDelayMsValue === 'number' && Number.isFinite(keyDelayMsValue)
        ? Math.max(0, keyDelayMsValue)
        : 0;
    const keyDelayJitterMsValue = options?.keyDelayJitterMs;
    const keyDelayJitterMs =
      typeof keyDelayJitterMsValue === 'number' && Number.isFinite(keyDelayJitterMsValue)
        ? Math.max(0, keyDelayJitterMsValue)
        : 0;
    const random = typeof options?.random === 'function' ? options.random : Math.random;
    const sleep = typeof options?.sleep === 'function' ? options.sleep : this.defaultSleep;
    const throwIfCancelled = options?.throwIfCancelled;

    for (const char of Array.from(textChunk)) {
      throwIfCancelled?.();
      const keyDefinition = this.resolvePrintableKeyDefinition(char);
      // Send full key lifecycle so spreadsheet/grid apps receive keydown/keyup, not just text insertion.
      await dispatchKeyEvent({
        type: 'rawKeyDown',
        key: char,
        code: keyDefinition.code,
        windowsVirtualKeyCode: keyDefinition.keyCode,
        nativeVirtualKeyCode: keyDefinition.keyCode,
      });
      await dispatchKeyEvent({
        type: 'char',
        key: char,
        code: keyDefinition.code,
        text: char,
        windowsVirtualKeyCode: keyDefinition.keyCode,
        nativeVirtualKeyCode: keyDefinition.keyCode,
      });
      await dispatchKeyEvent({
        type: 'keyUp',
        key: char,
        code: keyDefinition.code,
        windowsVirtualKeyCode: keyDefinition.keyCode,
        nativeVirtualKeyCode: keyDefinition.keyCode,
      });

      const interKeyDelayMs = this.resolveInterKeyDelayMs({
        keyDelayMs,
        keyDelayJitterMs,
        random,
      });
      if (interKeyDelayMs > 0) {
        throwIfCancelled?.();
        await sleep(interKeyDelayMs);
      }
    }
  }

  private static resolveInterKeyDelayMs(options: {
    keyDelayMs: number;
    keyDelayJitterMs: number;
    random: () => number;
  }): number {
    const { keyDelayMs, keyDelayJitterMs, random } = options;
    if (keyDelayMs <= 0 && keyDelayJitterMs <= 0) {
      return 0;
    }
    if (keyDelayJitterMs <= 0) {
      return keyDelayMs;
    }
    const entropy = random();
    const normalizedEntropy = Number.isFinite(entropy)
      ? Math.max(0, Math.min(0.999999, entropy))
      : 0;
    return keyDelayMs + Math.floor(normalizedEntropy * (keyDelayJitterMs + 1));
  }

  private static async defaultSleep(delayMs: number): Promise<void> {
    if (!(delayMs > 0)) {
      return;
    }
    await new Promise<void>(resolve => setTimeout(resolve, delayMs));
  }
}
