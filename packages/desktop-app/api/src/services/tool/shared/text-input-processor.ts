/**
 * Text input processing for PTY terminal tools
 *
 * IMPORTANT: All tools use \r for Enter/Return (terminal convention)
 *
 * Provides escape sequence and special-key processing for terminal input.
 */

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
