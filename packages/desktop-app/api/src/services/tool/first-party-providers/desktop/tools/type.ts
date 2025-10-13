import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES, SPECIAL_KEYS } from '../constants';

/**
 * Type tool - types text into the currently focused application
 */
export class TypeTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_type';
  }

  get name(): string {
    return '1p_desktop_type';
  }

  get description(): string {
    return 'Type text into the currently focused application. Supports escape sequences like \\n for Enter, \\t for Tab. Click on an input field first to focus it before typing.';
  }

  get shortDescription(): string {
    return 'Type text on desktop';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        text: {
          type: 'string',
          description:
            'Text to type. Supports escape sequences: \\n for Enter, \\t for Tab, \\\\ for backslash',
        },
        delay: {
          type: 'number',
          description:
            'Delay in milliseconds between each character (default: 0, useful for slower input fields)',
          default: 0,
          minimum: 0,
          maximum: 1000,
        },
      },
      required: ['text'],
    };
  }

  validateArgs(args: any): void {
    if (!args.text && args.text !== '') {
      throw new Error('text is required');
    }

    if (typeof args.text !== 'string') {
      throw new Error('text must be a string');
    }

    this.validateTextInput(args.text);

    if (args.delay !== undefined) {
      if (typeof args.delay !== 'number' || args.delay < 0 || args.delay > 1000) {
        throw new Error('delay must be a number between 0 and 1000 milliseconds');
      }
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const text = args.text;
      const delay = args.delay || 0;

      console.log(
        `⌨️  [Type] Typing text: "${text.substring(0, 50)}${text.length > 50 ? '...' : ''}"`
      );

      // Try cliclick first for better reliability
      const hasCliclick = await this.desktopService.hasCliclick();
      let method = 'unknown';
      const processedText = this.processEscapeSequences(text);

      if (hasCliclick) {
        await this.performCliclickType(processedText, delay);
        method = 'cliclick';
        console.log(`✅ [Type] Text typed using cliclick`);
      } else {
        await this.performAppleScriptType(processedText);
        method = 'applescript';
        console.log(`✅ [Type] Text typed using AppleScript`);
        console.log(`ℹ️  [Type] For more reliable typing, install cliclick: brew install cliclick`);
      }

      return this.formatSuccessResult(
        `Text typed successfully\n\n` +
          `**Length:** ${text.length} characters\n` +
          `**Method:** ${method}\n` +
          `${delay > 0 ? `**Delay:** ${delay}ms per character\n` : ''}` +
          `${!hasCliclick ? '\n**Tip:** Install cliclick for more reliable typing: `brew install cliclick`' : ''}`,
        {
          textLength: text.length,
          method,
          hasCliclick,
          delay,
          timestamp: new Date().toISOString(),
        }
      );
    } catch (error: any) {
      console.error(`❌ [Type] Error:`, error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.TYPE_FAILED, {
        textLength: args.text?.length,
        delay: args.delay,
      });
    }
  }

  /**
   * Perform typing using cliclick
   */
  private async performCliclickType(text: string, delay: number): Promise<void> {
    if (delay > 0) {
      // Type character by character with delay
      for (const char of text) {
        const escaped = this.escapeForCliclick(char);
        await this.executeCliclick(`t:${escaped}`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } else {
      // Type all at once
      const escaped = this.escapeForCliclick(text);
      await this.executeCliclick(`t:${escaped}`);
    }
  }

  /**
   * Perform typing using AppleScript (fallback)
   */
  private async performAppleScriptType(text: string): Promise<void> {
    // Split text into regular text and special keys
    const parts = this.splitTextWithSpecialKeys(text);

    for (const part of parts) {
      if (part.isSpecial) {
        // Handle special keys
        const script = `
          tell application "System Events"
            key code ${part.keyCode}
          end tell
        `.trim();
        await this.executeAppleScript(script);
      } else {
        // Handle regular text
        const escaped = this.escapeAppleScriptString(part.text);
        const script = `
          tell application "System Events"
            keystroke "${escaped}"
          end tell
        `.trim();
        await this.executeAppleScript(script);
      }
    }
  }

  /**
   * Escape text for cliclick
   */
  private escapeForCliclick(text: string): string {
    // cliclick requires quotes to be escaped
    return text.replace(/"/g, '\\"');
  }

  /**
   * Split text into parts with special keys identified
   */
  private splitTextWithSpecialKeys(
    text: string
  ): Array<{ text: string; isSpecial: boolean; keyCode?: number }> {
    const parts: Array<{ text: string; isSpecial: boolean; keyCode?: number }> = [];
    let currentText = '';

    for (let i = 0; i < text.length; i++) {
      const char = text[i];

      if (char === '\n') {
        // Flush current text
        if (currentText) {
          parts.push({ text: currentText, isSpecial: false });
          currentText = '';
        }
        // Add Enter key
        parts.push({ text: 'return', isSpecial: true, keyCode: 36 });
      } else if (char === '\t') {
        // Flush current text
        if (currentText) {
          parts.push({ text: currentText, isSpecial: false });
          currentText = '';
        }
        // Add Tab key
        parts.push({ text: 'tab', isSpecial: true, keyCode: 48 });
      } else {
        currentText += char;
      }
    }

    // Flush remaining text
    if (currentText) {
      parts.push({ text: currentText, isSpecial: false });
    }

    return parts;
  }
}
