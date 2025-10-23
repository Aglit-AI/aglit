import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES, SPECIAL_KEYS } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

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
    return 'Type text into a specific application window. Requires bundleId to scope typing to a particular app and optionally accepts a windowId (from `1p_desktop_view_application`) to ensure typing targets dialogs or secondary windows. Works in background with minimal disruption to user. Supported escape sequences: \\n (Enter), \\t (Tab), \\\\ (backslash). Hex escape sequences (\\xNN) are not supported.';
  }

  get shortDescription(): string {
    return 'Type text in app';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        bundleId: {
          type: 'string',
          description:
            'Bundle ID of the application to type in (e.g., "com.apple.reminders", "com.apple.mail"). Required to scope typing to specific app.',
        },
        text: {
          type: 'string',
          description:
            'Text to type. Supports escape sequences: \\n for Enter, \\t for Tab, \\\\ for backslash. Hex escapes (\\xNN) are not supported.',
        },
        delay: {
          type: 'number',
          description:
            'Delay in milliseconds between each character (default: 0, useful for slower input fields)',
          default: 0,
          minimum: 0,
          maximum: 1000,
        },
        windowId: {
          type: 'number',
          description:
            'Optional window ID from `1p_desktop_view_application`. Use this when the target app has multiple windows or dialogs (e.g., file pickers) to ensure the correct surface receives the keystrokes.',
        },
      },
      required: ['bundleId', 'text'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
    }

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

    if (args.windowId !== undefined) {
      const normalized = this.normalizeWindowId(args.windowId);
      if (normalized === undefined) {
        throw new Error(
          'windowId must be a positive identifier (number or "window:<id>") when provided'
        );
      }
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const bundleId: string = args.bundleId;
      const text = args.text;
      const delay = args.delay || 0;
      const originalWindowId = args.windowId;
      const windowId = this.normalizeWindowId(originalWindowId);

      // Get app name for logging
      const appName = await this.getAppNameFromBundleId(bundleId);

      let targetWindow =
        windowId !== undefined ? await this.desktopService.getWindowById(windowId, bundleId) : null;

      if (windowId !== undefined && !targetWindow) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
          bundleId,
          appName,
          windowId,
        });
      }

      let windowBounds = targetWindow?.bounds ?? null;

      console.log(
        `⌨️  [Type] Typing into ${appName}${
          originalWindowId
            ? ` (window ${originalWindowId})`
            : windowId
              ? ` (window ${windowId})`
              : ''
        }: "${text.substring(0, 50)}${text.length > 50 ? '...' : ''}"`
      );

      // Use executeWithFocusPreservation to minimize user disruption
      let windowFocused = false;
      const method = await this.executeWithFocusPreservation(async () => {
        if (targetWindow) {
          windowFocused = await this.desktopService.focusWindow(
            bundleId,
            targetWindow.id,
            targetWindow.ownerName || appName
          );

          if (!windowFocused) {
            console.warn(
              `⚠️  [Type] Unable to focus window ${targetWindow.id} for ${appName}. Proceeding with best-effort typing.`
            );
          } else {
            const refreshed = await this.desktopService.getWindowById(targetWindow.id, bundleId);
            if (refreshed) {
              targetWindow = refreshed;
              windowBounds = refreshed.bounds;
            }
          }
        }

        const processedText = this.processEscapeSequences(text);

        // Prefer Hammerspoon for low-latency background typing
        const hasHammerspoon = await this.desktopService.hasHammerspoon();
        if (hasHammerspoon) {
          try {
            await this.performHammerspoonType(bundleId, processedText, delay);
            console.log(`✅ [Type] Text typed using Hammerspoon`);
            return 'hammerspoon';
          } catch (hError: any) {
            console.warn(
              `⚠️  [Type] Hammerspoon typing failed, falling back:`,
              hError?.message || hError
            );
          }
        }

        // Try cliclick next for better reliability than AppleScript
        const hasCliclick = await this.desktopService.hasCliclick();
        const containsChord = this.containsModifierChord(processedText);

        if (hasCliclick && !containsChord) {
          await this.performCliclickType(bundleId, processedText, delay);
          console.log(`✅ [Type] Text typed using cliclick`);
          return 'cliclick';
        }

        await this.performAppleScriptType(bundleId, processedText);
        console.log(`✅ [Type] Text typed using AppleScript`);
        console.log(`ℹ️  [Type] For more reliable typing, install cliclick: brew install cliclick`);
        return 'applescript';
      });

      let screenshot = null;
      if (targetWindow) {
        try {
          screenshot = await this.captureWindowScreenshot(targetWindow, context, {
            appName,
            bundleId,
            recordLatest: true,
          });
        } catch (error: any) {
          console.warn(
            `⚠️  [Type] Failed to capture targeted window ${targetWindow.id}:`,
            error?.message || error
          );
        }
      }

      if (!screenshot) {
        screenshot = await this.captureApplicationScreenshot(bundleId, context, {
          appName,
        });
      }

      windowBounds = targetWindow?.bounds ?? windowBounds;

      const source = args?.initiatedBy === 'user' ? 'user' : 'automation';

      const successResult = this.formatSuccessResult(
        `Text typed successfully into ${appName}${
          originalWindowId
            ? ` (window ${originalWindowId})`
            : windowId
              ? ` (window ${windowId})`
              : ''
        }\n\n` +
          `**App:** ${appName}\n` +
          `**Bundle ID:** ${bundleId}\n` +
          (windowId ? `**Window ID:** ${windowId}\n` : '') +
          (windowBounds
            ? `**Window Bounds:** x=${windowBounds.x}, y=${windowBounds.y}, width=${windowBounds.width}, height=${windowBounds.height}\n`
            : '') +
          (windowFocused ? `**Window Focused:** Yes\n` : '') +
          `**Length:** ${text.length} characters\n` +
          `**Method:** ${method}\n` +
          `${delay > 0 ? `**Delay:** ${delay}ms per character\n` : ''}` +
          `\n✨ **Focus preserved** - User's current window restored after typing` +
          (windowFocused ? `\n🔍 Target window was brought to front before typing` : '') +
          (screenshot?.sessionAssetUri
            ? `\n\n📸 Screenshot saved at \`${screenshot.sessionAssetUri}\``
            : ''),
        {
          bundleId,
          appBundleId: bundleId,
          appName,
          textLength: text.length,
          method,
          hasHammerspoon: method === 'hammerspoon',
          hasCliclick: method === 'cliclick',
          delay,
          windowId: originalWindowId ?? windowId,
          windowFocused,
          windowBounds,
          windowTitle: screenshot?.windowTitle ?? targetWindow?.title,
          screenshotFileUri: screenshot?.fileUri,
          screenshotSessionAssetUri: screenshot?.sessionAssetUri,
          timestamp: new Date().toISOString(),
          desktopAppleBundleId: bundleId,
          latestScreenshot: screenshot?.sessionAssetUri ?? screenshot?.fileUri,
        },
        {
          bundleId,
          appName,
          windowId,
          action: 'type',
          source,
        }
      );

      return successResult;
    } catch (error: any) {
      console.error(`❌ [Type] Error:`, error);

      let errorMessage = error.message || ERROR_MESSAGES.TYPE_FAILED;

      // Provide more helpful error messages for common issues
      if (errorMessage.includes('timed out')) {
        errorMessage = `Typing timed out. The app may be unresponsive or the text contains unsupported characters.\n\n**Troubleshooting:**\n- Make sure ${args.bundleId || 'the app'} is running and responsive\n- Check if your text contains hex escape sequences (\\xNN) - these are not supported\n- Try simpler text first to verify the app is working`;
      } else if (errorMessage.includes('hex escape')) {
        errorMessage = `Text contains unsupported hex escape sequences (\\xNN).\n\n**Supported escape sequences:**\n- \\n for Enter\n- \\t for Tab\n- \\\\ for backslash\n\nHex escapes cause AppleScript timeouts and cannot be used.`;
      }

      return this.formatErrorResult(errorMessage, {
        bundleId: args.bundleId,
        textLength: args.text?.length,
        delay: args.delay,
      });
    }
  }

  /**
   * Perform typing using cliclick
   * Note: cliclick doesn't support app-specific typing, so we briefly activate the app first
   */
  private async performCliclickType(bundleId: string, text: string, delay: number): Promise<void> {
    // Activate the app briefly so cliclick can type in it
    const activateScript = `tell application id "${bundleId}" to activate`;
    // Some apps (e.g., CAD tools) need longer to acknowledge activation
    await this.executeAppleScript(activateScript, 15000);

    // Small delay to ensure app is active
    await new Promise(resolve => setTimeout(resolve, 100));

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
   * Targets specific app by bundle ID
   */
  private async performAppleScriptType(bundleId: string, text: string): Promise<void> {
    // Activate the app first so typing goes to it
    const activateScript = `tell application id "${bundleId}" to activate`;
    // Some apps (e.g., CAD tools) need longer to acknowledge activation
    await this.executeAppleScript(activateScript, 15000);

    // Small delay to ensure app is active
    await new Promise(resolve => setTimeout(resolve, 100));

    // Split text into regular text and special keys
    const parts = this.splitTextWithSpecialKeys(text);

    for (const part of parts) {
      if (part.isSpecial) {
        const appleModifiers = Array.isArray(part.mods)
          ? part.mods
              .map(mod => this.mapModifierToAppleScript(mod))
              .filter((mod): mod is string => Boolean(mod))
          : [];

        if (appleModifiers.length > 0) {
          const modifierList = appleModifiers.map(mod => `${mod} down`).join(', ');
          if (part.keyCode !== undefined) {
            const script = `
              tell application "System Events"
                key code ${part.keyCode} using {${modifierList}}
              end tell
            `.trim();
            await this.executeAppleScript(script);
          } else {
            const keyChar = this.escapeAppleScriptString(part.key ?? part.text ?? '');
            const script = `
              tell application "System Events"
                keystroke "${keyChar}" using {${modifierList}}
              end tell
            `.trim();
            await this.executeAppleScript(script);
          }
        } else if (part.keyCode !== undefined) {
          const script = `
            tell application "System Events"
              key code ${part.keyCode}
            end tell
          `.trim();
          await this.executeAppleScript(script);
        } else {
          const keyChar = this.escapeAppleScriptString(part.key ?? part.text ?? '');
          const script = `
            tell application "System Events"
              keystroke "${keyChar}"
            end tell
          `.trim();
          await this.executeAppleScript(script);
        }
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
  private containsModifierChord(text: string): boolean {
    return /<[^>]+\+[^>]+>/.test(text);
  }

  private splitTextWithSpecialKeys(text: string): Array<{
    text: string;
    isSpecial: boolean;
    keyCode?: number;
    key?: string;
    mods?: string[];
  }> {
    const parts: Array<{
      text: string;
      isSpecial: boolean;
      keyCode?: number;
      key?: string;
      mods?: string[];
    }> = [];
    let currentText = '';

    const flushText = () => {
      if (currentText) {
        parts.push({ text: currentText, isSpecial: false });
        currentText = '';
      }
    };

    const parseSequence = (startIndex: number) => {
      if (text[startIndex] !== '<') {
        return null;
      }
      const endIndex = text.indexOf('>', startIndex + 1);
      if (endIndex === -1) {
        return null;
      }
      const token = text.slice(startIndex + 1, endIndex).trim();
      if (!token) {
        return null;
      }

      const segments = token
        .split('+')
        .map(part => part.trim())
        .filter(Boolean);
      if (segments.length === 0) {
        return null;
      }

      const keySegment = segments[segments.length - 1];
      const modifierSegments = segments.slice(0, -1);

      const mods = modifierSegments
        .map(mod => this.normalizeModifierName(mod))
        .filter((mod): mod is string => Boolean(mod));
      const normalizedMods = mods.length > 0 ? mods : undefined;

      const key = this.normalizeKeyName(keySegment);
      const keyCode = this.mapSpecialKeyToKeyCode(key);

      return {
        consumed: endIndex - startIndex + 1,
        entry: {
          text: key,
          isSpecial: true,
          keyCode,
          key,
          mods: normalizedMods,
        },
      } as const;
    };

    for (let i = 0; i < text.length; i++) {
      const char = text[i];

      if (char === '\n') {
        flushText();
        parts.push({ text: 'return', isSpecial: true, keyCode: 36, key: 'return' });
      } else if (char === '\t') {
        flushText();
        parts.push({ text: 'tab', isSpecial: true, keyCode: 48, key: 'tab' });
      } else if (char === '<') {
        const sequence = parseSequence(i);
        if (sequence) {
          flushText();
          parts.push(sequence.entry);
          i += sequence.consumed - 1;
          continue;
        }
        currentText += char;
      } else {
        currentText += char;
      }
    }

    flushText();

    return parts;
  }

  private normalizeModifierName(mod: string): string | null {
    const normalized = mod.toLowerCase();
    switch (normalized) {
      case 'cmd':
      case 'command':
      case '⌘':
        return 'cmd';
      case 'ctrl':
      case 'control':
      case '⌃':
        return 'ctrl';
      case 'alt':
      case 'option':
      case '⌥':
        return 'alt';
      case 'shift':
      case '⇧':
        return 'shift';
      case 'fn':
        return 'fn';
      default:
        return null;
    }
  }

  private mapModifierToAppleScript(mod: string): string | null {
    switch (mod.toLowerCase()) {
      case 'cmd':
        return 'command';
      case 'ctrl':
        return 'control';
      case 'alt':
        return 'option';
      case 'shift':
        return 'shift';
      case 'fn':
        return 'fn';
      default:
        return null;
    }
  }

  private mapSpecialKeyToKeyCode(key: string): number | undefined {
    switch (key.toLowerCase()) {
      case 'return':
        return 36;
      case 'tab':
        return 48;
      case 'escape':
        return 53;
      case 'delete':
      case 'backspace':
        return 51;
      case 'space':
        return 49;
      case 'left':
        return 123;
      case 'right':
        return 124;
      case 'down':
        return 125;
      case 'up':
        return 126;
      default:
        return undefined;
    }
  }

  private normalizeKeyName(key: string): string {
    const normalized = key.toLowerCase();
    switch (normalized) {
      case 'return':
      case 'enter':
      case '↩':
        return 'return';
      case 'tab':
      case '⇥':
        return 'tab';
      case 'escape':
      case 'esc':
      case '⎋':
        return 'escape';
      case 'space':
      case 'spacebar':
        return 'space';
      case 'backspace':
      case 'delete':
        return 'delete';
      case 'left':
      case 'arrowleft':
        return 'left';
      case 'right':
      case 'arrowright':
        return 'right';
      case 'up':
      case 'arrowup':
        return 'up';
      case 'down':
      case 'arrowdown':
        return 'down';
      default:
        return key;
    }
  }

  /**
   * Perform typing via Hammerspoon CLI
   */
  private async performHammerspoonType(
    bundleId: string,
    text: string,
    delay: number
  ): Promise<void> {
    const parts = this.splitTextWithSpecialKeys(text);
    const luaLines: string[] = [];

    const escapedBundleId = this.escapeLuaString(bundleId);
    luaLines.push(`local bundleId = "${escapedBundleId}"`);
    luaLines.push(`hs.application.launchOrFocusByBundleID(bundleId)`);
    luaLines.push(`local app = hs.application.get(bundleId)`);
    luaLines.push(`if app then app:activate(true) hs.timer.usleep(200000) end`);
    luaLines.push(`local function typeText(value) hs.eventtap.keyStrokes(value) end`);
    const microDelay = delay > 0 ? Math.max(0, Math.floor(delay * 1000)) : 0;
    if (microDelay > 0) {
      luaLines.push(`local function typeWithDelay(value)`);
      luaLines.push(`  typeText(value)`);
      luaLines.push(`  hs.timer.usleep(${microDelay})`);
      luaLines.push(`end`);
    }
    luaLines.push(
      [
        'local function pressKey(key)',
        '  if type(key) == "table" then',
        '    local mods = key.mods or {}',
        '    if type(mods) == "string" then',
        '      mods = { mods }',
        '    end',
        '    hs.eventtap.keyStroke(mods, key.key or key.text or "")',
        '  else',
        '    hs.eventtap.keyStroke({}, key)',
        '  end',
        'end',
      ].join('\n')
    );

    for (const part of parts) {
      if (part.isSpecial && part.text) {
        const escapedKey = this.escapeLuaString(part.text);
        if (Array.isArray(part.mods) && part.mods.length > 0) {
          const modsTable = `{${part.mods.map(mod => `"${mod}"`).join(', ')}}`;
          const baseKey = this.escapeLuaString(part.key ?? part.text);
          luaLines.push(`pressKey({ mods = ${modsTable}, key = "${baseKey}" })`);
        } else {
          luaLines.push(`pressKey("${escapedKey}")`);
        }
      } else if (part.text) {
        if (microDelay > 0) {
          for (const char of part.text) {
            const escapedChar = this.escapeLuaString(char);
            luaLines.push(`typeWithDelay("${escapedChar}")`);
          }
        } else {
          const escapedText = this.escapeLuaString(part.text);
          luaLines.push(`typeText("${escapedText}")`);
        }
      }
    }

    luaLines.push('return "ok"');

    const luaScript = luaLines.join('\n');
    await this.executeHammerspoon(luaScript, 15000);
  }
}
