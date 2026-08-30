/**
 * Unified Text Input Processor for all type tools
 *
 * IMPORTANT: All tools use \r for Enter/Return (terminal convention)
 *
 * This module provides consistent escape sequence processing across:
 * - Terminal (PTY)
 * - Desktop (AppleScript)
 * - Browser (Playwright)
 * - Mobile (iOS/Android)
 */

/**
 * Shared tool description template for all type tools
 */
export const TYPING_TOOL_DESCRIPTION_TEMPLATE = `Escape sequences: \\r=Enter, \\n=Newline, \\t=Tab, \\\\=Backslash, <Escape>=Esc key. Example: "ls -la\\r" executes command.`;

/**
 * Base text input processor with common escape sequence handling
 */
export class TextInputProcessor {
  /**
   * Process basic escape sequences
   * Handles \r, \n, \t, and \\
   */
  processEscapeSequences(text: string): string {
    return text
      .replace(/\\r/g, '\r') // \r = Enter/Return (ALL tools)
      .replace(/\\n/g, '\n') // \n = Newline (line separator)
      .replace(/\\t/g, '\t') // \t = Tab
      .replace(/\\\\/g, '\\'); // \\ = literal backslash
  }

  /**
   * Expand special key notation like <Enter>, <Tab>, <Escape>
   * Subclasses override this for framework-specific mapping
   */
  expandSpecialKeys(text: string): string {
    // Base implementation - subclasses override
    return text;
  }

  /**
   * Handle over-escaped sequences from LLM
   * Auto-corrects double escaping
   */
  handleOverEscaping(text: string): string {
    // Already handled by processEscapeSequences
    // LLM writes "pwd\\r" in JSON → becomes "pwd\r" literal → processEscapeSequences converts to actual \r
    return text;
  }

  /**
   * Full text processing pipeline
   */
  process(text: string): string {
    let processed = this.processEscapeSequences(text);
    processed = this.expandSpecialKeys(processed);
    return processed;
  }
}

/**
 * PTY Terminal text processor
 * - Full hex escape support (\xNN)
 * - \r executes commands
 * - Supports <Enter>, <Ctrl+C>, <Tab> notation
 */
export class PTYTextProcessor extends TextInputProcessor {
  /**
   * Process hex escape sequences (\xNN)
   */
  processHexEscapes(text: string): string {
    return text.replace(/\\x([0-9a-fA-F]{2})/g, (_: string, hex: string) =>
      String.fromCharCode(parseInt(hex, 16))
    );
  }

  /**
   * Expand special key chords like <Ctrl+C>, <Enter>
   */
  expandSpecialKeys(text: string): string {
    // Map special key notation to control characters
    return text
      .replace(/<Enter>/gi, '\r')
      .replace(/<Return>/gi, '\r')
      .replace(/<Tab>/gi, '\t')
      .replace(/<Escape>/gi, '\x1b')
      .replace(/<Esc>/gi, '\x1b')
      .replace(/<Ctrl\+C>/gi, '\x03')
      .replace(/<Ctrl\+D>/gi, '\x04')
      .replace(/<Ctrl\+Z>/gi, '\x1a');
  }

  process(text: string): string {
    let processed = this.processEscapeSequences(text);
    processed = this.processHexEscapes(processed);
    processed = this.expandSpecialKeys(processed);
    return processed;
  }
}

/**
 * AppleScript text processor (for desktop automation)
 * - NO hex escapes (causes AppleScript timeout)
 * - \r mapped to "return" keyCode 36
 * - Special key notation to keyCodes
 */
export class AppleScriptTextProcessor extends TextInputProcessor {
  /**
   * Split text into segments of regular text and special keys
   * Returns array of {type: 'text' | 'key', value: string}
   */
  splitTextWithSpecialKeys(
    text: string
  ): Array<{ type: 'text' | 'key'; value: string; keyCode?: number; modifiers?: string[] }> {
    const segments: Array<{
      type: 'text' | 'key';
      value: string;
      keyCode?: number;
      modifiers?: string[];
    }> = [];

    // First, process basic escape sequences
    const processed = this.processEscapeSequences(text);

    // Pattern to match <Key> or <Modifier+Key> notation
    const specialKeyPattern = /<((?:Cmd|Ctrl|Shift|Alt|Option)\+)?([A-Za-z]+|[^>]+)>/g;

    const pushTextAndControlKeys = (value: string) => {
      let buffer = '';
      const flushBuffer = () => {
        if (!buffer) return;
        segments.push({ type: 'text', value: buffer });
        buffer = '';
      };
      for (const character of value) {
        if (character === '\r' || character === '\n' || character === '\t') {
          flushBuffer();
          const keyName = character === '\t' ? 'Tab' : 'Enter';
          segments.push({
            type: 'key',
            value: keyName,
            keyCode: this.getKeyCode(keyName),
          });
        } else {
          buffer += character;
        }
      }
      flushBuffer();
    };

    let lastIndex = 0;
    let match;

    while ((match = specialKeyPattern.exec(processed)) !== null) {
      // Add text before this match
      if (match.index > lastIndex) {
        const textSegment = processed.slice(lastIndex, match.index);
        if (textSegment) pushTextAndControlKeys(textSegment);
      }

      // Parse modifiers and key
      const modifierPart = match[1]; // e.g., "Cmd+" or "Shift+"
      const keyPart = match[2]; // e.g., "Enter" or "S"

      const modifiers: string[] = [];
      if (modifierPart) {
        const modName = modifierPart.slice(0, -1); // Remove "+"
        if (modName === 'Cmd') modifiers.push('command');
        if (modName === 'Ctrl') modifiers.push('control');
        if (modName === 'Shift') modifiers.push('shift');
        if (modName === 'Alt' || modName === 'Option') modifiers.push('option');
      }

      // Map key name to keyCode
      const keyCode = this.getKeyCode(keyPart);

      segments.push({
        type: 'key',
        value: keyPart,
        keyCode,
        modifiers: modifiers.length > 0 ? modifiers : undefined,
      });

      lastIndex = match.index + match[0].length;
    }

    // Add remaining text
    if (lastIndex < processed.length) {
      const textSegment = processed.slice(lastIndex);
      if (textSegment) pushTextAndControlKeys(textSegment);
    }

    return segments;
  }

  /**
   * Map key names to AppleScript keyCodes
   */
  private getKeyCode(keyName: string): number {
    const keyMap: Record<string, number> = {
      return: 36,
      enter: 36,
      tab: 48,
      escape: 53,
      esc: 53,
      delete: 51,
      backspace: 51,
      space: 49,
      left: 123,
      right: 124,
      down: 125,
      up: 126,
    };

    const normalized = keyName.toLowerCase();
    return keyMap[normalized] ?? 36; // Default to return
  }

  /**
   * Convert \r, \n, \t to their corresponding key names
   * (AppleScript uses keyCode 36 for return, etc.)
   */
  expandSpecialKeys(text: string): string {
    // For AppleScript, we handle \r, \n, \t at execution time
    // This method is used for <Key> notation only
    return text;
  }
}

/**
 * Playwright text processor (for browser automation)
 * - \r mapped to "Enter" key press
 * - Delegates to Playwright keyboard API
 */
export class PlaywrightTextProcessor extends TextInputProcessor {
  /**
   * Expand special key notation to Playwright key names
   */
  expandSpecialKeys(text: string): string {
    return text
      .replace(/<Enter>/gi, '\r')
      .replace(/<Return>/gi, '\r')
      .replace(/<Tab>/gi, '\t')
      .replace(/<Escape>/gi, '\x1b')
      .replace(/<Esc>/gi, '\x1b');
  }

  /**
   * Split text into segments for Playwright type/press API
   * Returns segments of regular text and special keys
   */
  splitForPlaywright(text: string): Array<{ type: 'text' | 'key'; value: string }> {
    const processed = this.process(text);
    const segments: Array<{ type: 'text' | 'key'; value: string }> = [];

    let buffer = '';

    for (const char of processed) {
      if (char === '\r') {
        if (buffer) {
          segments.push({ type: 'text', value: buffer });
          buffer = '';
        }
        segments.push({ type: 'key', value: 'Enter' });
      } else if (char === '\t') {
        if (buffer) {
          segments.push({ type: 'text', value: buffer });
          buffer = '';
        }
        segments.push({ type: 'key', value: 'Tab' });
      } else if (char === '\x1b') {
        if (buffer) {
          segments.push({ type: 'text', value: buffer });
          buffer = '';
        }
        segments.push({ type: 'key', value: 'Escape' });
      } else {
        buffer += char;
      }
    }

    if (buffer) {
      segments.push({ type: 'text', value: buffer });
    }

    return segments;
  }
}

/**
 * Mobile text processor (for iOS/Android automation)
 * - Platform-specific (iOS/Android)
 * - \r sends Return key
 */
export class MobileTextProcessor extends TextInputProcessor {
  constructor(private platform: 'ios' | 'android' = 'ios') {
    super();
  }

  /**
   * Expand special keys for mobile platforms
   */
  expandSpecialKeys(text: string): string {
    return text.replace(/<Enter>/gi, '\r').replace(/<Return>/gi, '\r');
  }

  /**
   * Split text for mobile typing API
   * Returns text segments and whether to press return
   */
  splitForMobile(text: string): { text: string; pressReturn: boolean } {
    const processed = this.process(text);

    // Check if text ends with \r
    const pressReturn = processed.endsWith('\r');
    const cleanText = pressReturn ? processed.slice(0, -1) : processed;

    return {
      text: cleanText,
      pressReturn,
    };
  }
}
