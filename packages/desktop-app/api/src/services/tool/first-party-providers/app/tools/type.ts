import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { DesktopService } from '../../../../core/desktop-service';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import {
  AppleScriptTextProcessor,
  TYPING_TOOL_DESCRIPTION_TEMPLATE,
} from '../../../shared/text-input-processor';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

/**
 * Type tool - types text into the currently focused application
 */
export class AppTypeTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_app_type';
  }

  get name(): string {
    return '1p_app_type';
  }

  get description(): string {
    return `Type text into a specific application window. Requires bundleId to scope typing to a particular app and optionally accepts a windowId to ensure typing targets dialogs or secondary windows. Works in background with minimal disruption to user.

${TYPING_TOOL_DESCRIPTION_TEMPLATE}

App-specific notes:
- Hex escape sequences (\\xNN) are NOT supported (AppleScript limitation)
- For autocomplete-heavy apps (FreeCAD, Xcode, VS Code): Use dismissAutocomplete parameter or <Escape> in text
- Increase delay parameter (50-100ms) to slow typing and reduce autocomplete triggers

Example: {"bundleId": "com.apple.Terminal", "text": "ls -la\\r"}`;
  }

  get shortDescription(): string {
    return 'Type text in app';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'app';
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
            'Text to type. Use \\r for Enter, \\t for Tab, \\\\ for backslash. Hex escapes (\\xNN) NOT supported. Example: "ls -la\\r" or "<Escape>Part.makeCylinder(5,25)\\r" for autocomplete apps.',
        },
        delay: {
          type: 'number',
          description:
            'Delay in milliseconds between each character (default: 0, useful for slower input fields or reducing autocomplete triggers)',
          default: 0,
          minimum: 0,
          maximum: 1000,
        },
        dismissAutocomplete: {
          type: 'boolean',
          description:
            'Automatically press Escape before and after typing to dismiss autocomplete popups (useful for CAD software, IDEs, code editors like FreeCAD, Xcode, VS Code)',
          default: false,
        },
        windowId: {
          type: 'number',
          description:
            'Optional window ID from `1p_app_visual_analysis`. Use this when the target app has multiple windows or dialogs (e.g., file pickers) to ensure the correct surface receives the keystrokes.',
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

      if (!context?.agentId || !context?.sessionId) {
        return this.formatErrorResult(ERROR_MESSAGES.SESSION_CONTEXT_REQUIRED, {
          bundleId: args.bundleId,
        });
      }

      const bundleId: string = args.bundleId;
      const text = args.text;
      const delay = args.delay || 0;
      const dismissAutocomplete = args.dismissAutocomplete ?? false;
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
        `⌨️  [AppType] Typing into ${appName}${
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
              `⚠️  [AppType] Unable to focus window ${targetWindow.id} for ${appName}. Proceeding with best-effort typing.`
            );
          } else {
            const refreshed = await this.desktopService.getWindowById(targetWindow.id, bundleId);
            if (refreshed) {
              targetWindow = refreshed;
              windowBounds = refreshed.bounds;
            }
          }
        }

        // Process text using shared AppleScriptTextProcessor
        const textProcessor = new AppleScriptTextProcessor();
        const processedText = textProcessor.process(text);

        // Activate the app first (if we have a bundleId) - macOS only for now
        if (bundleId && process.platform === 'darwin') {
          try {
            const activateScript = `tell application id "${bundleId}" to activate`;
            await this.executeAppleScript(activateScript, 5000);
            await new Promise(resolve => setTimeout(resolve, 100));
          } catch (error: any) {
            console.warn(
              `⚠️  [AppType] Failed to activate app ${bundleId}:`,
              error?.message || error
            );
          }
        }

        // Send Escape before typing if dismissAutocomplete is enabled
        if (dismissAutocomplete) {
          console.log(`⌨️  [AppType] Sending Escape before typing to dismiss autocomplete`);
          try {
            await this.sendEscapeKey();
            await new Promise(resolve => setTimeout(resolve, 100));
          } catch (error: any) {
            console.warn(
              `⚠️  [AppType] Failed to send Escape before typing:`,
              error?.message || error
            );
          }
        }

        // Delegate to platform-specific automation implementation
        await this.desktopService.type(processedText, delay);

        // Send Escape after typing if dismissAutocomplete is enabled
        if (dismissAutocomplete) {
          console.log(`⌨️  [AppType] Sending Escape after typing to dismiss autocomplete`);
          try {
            await new Promise(resolve => setTimeout(resolve, 100));
            await this.sendEscapeKey();
          } catch (error: any) {
            console.warn(
              `⚠️  [AppType] Failed to send Escape after typing:`,
              error?.message || error
            );
          }
        }

        const method = this.desktopService.getAutomationMethod();
        console.log(`✅ [AppType] Text typed using ${method}`);

        // Capture app frame after typing if we have context
        if (context?.agentId && context?.sessionId && bundleId && windowId !== undefined) {
          try {
            const { deriveDesktopStreamId } = await import(
              '../../../../provider/utils/tool-event-utils'
            );
            const streamId = deriveDesktopStreamId(context.sessionId, {
              bundleId,
              windowId,
            });
            await this.desktopService.captureAppFrame({
              agentId: context.agentId,
              sessionId: context.sessionId,
              streamId,
              bundleId,
              windowId,
            });
          } catch (error) {
            console.warn('⚠️  [AppType] Failed to capture frame:', error);
          }
        }

        return method;
      });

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
          {
            bundleId,
            appBundleId: bundleId,
            appName,
            text, // Add the actual text for annotation
            textLength: text.length,
            method,
            delay,
            windowId: originalWindowId ?? windowId,
            windowFocused,
            windowBounds,
            windowTitle: targetWindow?.title,
            timestamp: new Date().toISOString(),
            desktopAppleBundleId: bundleId,
          },
        {
          bundleId,
          appName,
          windowId,
          windowTitle: targetWindow?.title,
          action: 'type',
          text, // Add the text to the action metadata
          source,
        }
      );

      if (!successResult._meta) {
        successResult._meta = {};
      }
      (successResult._meta as Record<string, unknown>).skipAutoAnnotation = true;

      // Annotate both app and desktop live streams with the type action
      if (context?.agentId && context?.sessionId && bundleId) {
        try {
          const { deriveDesktopStreamId } = await import(
            '../../../../provider/utils/tool-event-utils'
          );
          const streamControllerService = container.resolve(LiveStreamControllerService);

          // If no windowId provided, get the frontmost window for this app
          let finalWindowId = originalWindowId ?? windowId;
          let targetWindow: any = null;
          if (finalWindowId === undefined) {
            try {
              const windows = await this.desktopService.getWindows(bundleId);
              const frontmost = windows.find(w => w.isFrontmost);
              if (frontmost) {
                finalWindowId = frontmost.id;
                targetWindow = frontmost;
                console.log(`✅ [AppType] Using frontmost window ${finalWindowId} for ${bundleId}`);
              }
            } catch (error) {
              console.warn('⚠️  [AppType] Failed to get frontmost window:', error);
            }
          } else {
            try {
              targetWindow = await this.desktopService.getWindowById(finalWindowId, bundleId);
            } catch (error) {
              console.warn('⚠️  [AppType] Failed to get target window:', error);
            }
          }

          // Annotate the app stream - but only if we have a windowId
          // Without a windowId, deriveDesktopStreamId creates a generic stream with no frames
          if (finalWindowId !== undefined) {
            const appStreamId = deriveDesktopStreamId(context.sessionId, {
              bundleId,
              windowId: finalWindowId,
              metadata: successResult._meta,
            });
            await streamControllerService.annotateStreamAction({
              agentId: context.agentId,
              sessionId: context.sessionId,
              streamId: appStreamId,
              streamType: 'app',
              toolResult: successResult,
            });
          } else {
            console.warn(
              `⚠️  [AppType] Skipping app stream annotation - no windowId available for ${bundleId}`
            );
          }

          // Also annotate the desktop stream (for desktop full screen view)
          // Find which display contains the window
          if (targetWindow?.bounds) {
            try {
              const displays = await this.desktopService.getDisplays();
              let targetDisplay: any = null;

              // Find the display that contains the window's center point
              const centerX = targetWindow.bounds.x + targetWindow.bounds.width / 2;
              const centerY = targetWindow.bounds.y + targetWindow.bounds.height / 2;

              for (const display of displays) {
                const bounds = display.bounds;
                if (
                  centerX >= bounds.x &&
                  centerX < bounds.x + bounds.width &&
                  centerY >= bounds.y &&
                  centerY < bounds.y + bounds.height
                ) {
                  targetDisplay = display;
                  break;
                }
              }

              if (targetDisplay) {
                const desktopStreamId = deriveDesktopStreamId(context.sessionId, {
                  displayId: targetDisplay.id,
                  metadata: successResult._meta,
                });
                await streamControllerService.annotateStreamAction({
                  agentId: context.agentId,
                  sessionId: context.sessionId,
                  streamId: desktopStreamId,
                  streamType: 'desktop',
                  toolResult: successResult,
                });
                console.log(
                  `✅ [AppType] Annotated desktop stream ${desktopStreamId} for display ${targetDisplay.id}`
                );
              }
            } catch (error) {
              console.warn('⚠️  [AppType] Failed to annotate desktop stream:', error);
            }
          }
        } catch (error) {
          console.warn('⚠️  [AppType] Failed to annotate live stream:', error);
        }
      }

      return successResult;
    } catch (error: any) {
      console.error(`❌ [AppType] Error:`, error);

      let errorMessage = error.message || ERROR_MESSAGES.TYPE_FAILED;

      // Provide more helpful error messages for common issues
      if (errorMessage.includes('timed out')) {
        errorMessage = `Typing timed out. The app may be unresponsive or the text contains unsupported characters.\n\n**Troubleshooting:**\n- Make sure ${args.bundleId || 'the app'} is running and responsive\n- Check if your text contains hex escape sequences (\\xNN) - these are not supported\n- Try simpler text first to verify the app is working`;
      } else if (errorMessage.includes('hex escape')) {
        errorMessage = `Text contains unsupported hex escape sequences (\\xNN).\n\n**Supported escape sequences:**\n- \\r for Enter\n- \\t for Tab\n- \\\\ for backslash\n- <Escape> for Escape key\n\nHex escapes cause AppleScript timeouts and cannot be used.`;
      }

      return this.formatErrorResult(errorMessage, {
        bundleId: args.bundleId,
        textLength: args.text?.length,
        delay: args.delay,
      });
    }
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
   * Send Escape key to dismiss autocomplete popups
   */
  private async sendEscapeKey(): Promise<void> {
    // Escape key code is 53 in macOS
    const script = `tell application "System Events" to key code 53`;
    await this.executeAppleScript(script, 5000);
  }
}
