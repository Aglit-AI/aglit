import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import {
  AppleScriptTextProcessor,
  TYPING_TOOL_DESCRIPTION_TEMPLATE,
} from '../../../shared/text-input-processor';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool, extractReasonFromArgs } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { AppFocusLock } from '../../desktop/utils/app-focus-lock';

/**
 * Type tool - types text into a specific application window without stealing focus
 */
export class DesktopTypeTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_type';
  }

  get name(): string {
    return 'p1_desktop_type';
  }

  get displayName(): string {
    return 'Type in Application';
  }

  get description(): string {
    return `Type text into a specific application window. Requires appId to scope typing to a particular app and optionally accepts a windowId to ensure typing targets dialogs or secondary windows. Executes in the background without bringing the window to the front.

${TYPING_TOOL_DESCRIPTION_TEMPLATE}

App-specific notes:
- Hex escape sequences (\\xNN) are NOT supported (AppleScript limitation)
- For autocomplete-heavy apps (FreeCAD, Xcode, VS Code): Use dismissAutocomplete parameter or <Escape> in text
- Increase delay parameter (50-100ms) to slow typing and reduce autocomplete triggers
- Set submit_command=true to automatically press Enter after typing (for commands/forms)

Example: {"appId": "com.apple.Terminal", "text": "ls -la", "submit_command": true}`;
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
    return false; // Typing can execute commands or submit forms - require approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        appId: {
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
        submit_command: {
          type: 'boolean',
          description:
            'Set to true to automatically press Enter after typing (appends \\r). Use for executing commands or submitting forms. Defaults to false.',
          default: false,
        },
        reason: {
          type: 'string',
          description:
            'Brief explanation for why this text is being typed (e.g., "install dependencies", "search project"). Displayed in the live stream footer.',
        },
        windowId: {
          type: 'number',
          description:
            'Window ID to target (required). Use the App View tool to enumerate windows and choose the desired dialog or surface.',
        },
      },
      required: ['appId', 'text', 'windowId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.appId || typeof args.appId !== 'string') {
      throw new Error('appId is required and must be a string');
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

    const normalizedWindowId = this.normalizeWindowId(args.windowId);
    if (normalizedWindowId === undefined) {
      throw new Error('windowId is required and must be a valid window identifier');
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
          appId: args.appId,
        });
      }

      const appId: string = args.appId;
      const submitCommand = args.submit_command === true;
      // Append \r to execute the command when submit_command is true
      const text = submitCommand && !args.text.endsWith('\\r') && !args.text.endsWith('\r')
        ? args.text + '\r'
        : args.text;
      const reason = extractReasonFromArgs(args, '');
      const delay = args.delay || 0;
      const dismissAutocomplete = args.dismissAutocomplete ?? false;
      const originalWindowId = args.windowId;

      // Get app name for logging
      const appName = await this.getAppNameFromBundleId(appId);

      const normalizedWindowId = this.normalizeWindowId(originalWindowId);
      if (normalizedWindowId === undefined) {
        throw new Error('windowId is required and must be a valid window identifier');
      }
      const targetWindow = await this.desktopService.getWindowById(normalizedWindowId, appId);
      const windowId = normalizedWindowId;

      if (!targetWindow) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
          appId,
          appName,
          windowId,
        });
      }

      let windowBounds = targetWindow?.bounds ?? null;

      console.log(
        `⌨️  [DesktopType] Typing into ${appName}${
          originalWindowId
            ? ` (window ${originalWindowId})`
            : windowId
              ? ` (window ${windowId})`
              : ''
        }: "${text.substring(0, 50)}${text.length > 50 ? '...' : ''}"`
      );

      const textProcessor = new AppleScriptTextProcessor();
      const processedText = textProcessor.process(text);
      const textSegments = textProcessor.splitTextWithSpecialKeys(text);

      let targetPid =
        typeof targetWindow?.ownerProcessId === 'number' && targetWindow.ownerProcessId > 0
          ? targetWindow.ownerProcessId
          : null;

      if (!targetPid) {
        targetPid = await this.desktopService.getPidByBundleId(appId);
      }

      const canUseBackgroundTyping =
        process.platform === 'darwin' && targetPid !== null && targetPid > 0;
      let method: string;
      let inputMode: 'background' | 'global_event' = 'global_event';

      const sendAutocompleteEscape = async (phase: 'before' | 'after') => {
        if (!dismissAutocomplete) {
          return;
        }
        console.log(
          `⌨️  [DesktopType] Sending Escape ${phase === 'before' ? 'before' : 'after'} typing to dismiss autocomplete`
        );
        try {
          await this.sendEscapeKey({ appId, pid: targetPid });
          await new Promise(resolve => setTimeout(resolve, 100));
        } catch (error: any) {
          console.warn(
            `⚠️  [DesktopType] Failed to send Escape ${phase} typing:`,
            error?.message || error
          );
        }
      };

      if (canUseBackgroundTyping) {
        await sendAutocompleteEscape('before');
        await this.typeUsingBackgroundProcess(targetPid!, textSegments, delay);
        await sendAutocompleteEscape('after');
        method = 'background_process';
        inputMode = 'background';
        console.log('✅ [DesktopType] Text typed using background CGEvent process targeting');
      } else {
        console.warn(
          '⚠️  [DesktopType] Background typing unavailable; falling back to foreground automation.'
        );
        await AppFocusLock.runWithLock('DesktopTypeTool', async () => {
          await sendAutocompleteEscape('before');
          await this.desktopService.type(processedText, delay);
          await sendAutocompleteEscape('after');
        });
        method = this.desktopService.getAutomationMethod();
        console.log(`✅ [DesktopType] Text typed using ${method}`);
      }

      // Capture app frame after typing
      await this.captureAppFrameAfterAction(context, {
        appId,
        windowId,
        appName,
        windowName: targetWindow?.title,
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
          `**Bundle ID:** ${appId}\n` +
          (windowId ? `**Window ID:** ${windowId}\n` : '') +
          (windowBounds
            ? `**Window Bounds:** x=${windowBounds.x}, y=${windowBounds.y}, width=${windowBounds.width}, height=${windowBounds.height}\n`
            : '') +
          `**Length:** ${text.length} characters\n` +
          `**Method:** ${method}\n` +
          `**Input Mode:** ${inputMode === 'background' ? 'Background (no focus change)' : 'Foreground event stream'}\n` +
          (reason ? `**Reason:** ${reason}\n` : '') +
          `${delay > 0 ? `**Delay:** ${delay}ms per character\n` : ''}` +
          {
            appId,
            appBundleId: appId,
            appName,
            text, // Add the actual text for annotation
            textLength: text.length,
            method,
            inputMode,
            delay,
            windowId: originalWindowId ?? windowId,
            windowBounds,
            windowTitle: targetWindow?.title,
            timestamp: new Date().toISOString(),
            desktopAppleBundleId: appId,
            toolReason: reason,
          },
        {
          appId,
          appName,
          windowId,
          windowTitle: targetWindow?.title,
          action: 'type',
          text, // Add the text to the action metadata
          source,
          reason,
          inputMode,
        }
      );

      if (!successResult.metadata) {
        successResult.metadata = {};
      }
      (successResult.metadata as Record<string, unknown>).toolReason = reason;
      if (!successResult._meta) {
        successResult._meta = {};
      }
      (successResult._meta as Record<string, unknown>).toolReason = reason;

      // Annotate both app and desktop live streams with the type action
      if (context?.agentId && context?.sessionId && appId) {
        try {
          const { deriveDesktopStreamId } = await import(
            '../../../../provider/support/tool-event-service'
          );
          const streamControllerService = container.resolve(LiveStreamControllerService);

          let annotatedWindow: any = null;
          if (windowId !== undefined) {
            try {
              annotatedWindow = await this.desktopService.getWindowById(windowId, appId);
            } catch (error) {
              console.warn('⚠️  [DesktopType] Failed to get target window:', error);
            }
          }

          const appStreamId = deriveDesktopStreamId(context.sessionId, {
            appId,
            windowId,
            metadata: successResult._meta,
          });
          await streamControllerService.annotateStreamAction({
            agentId: context.agentId,
            sessionId: context.sessionId,
            streamId: appStreamId,
            streamType: 'app',
            toolResult: successResult,
          });

          // Also annotate the desktop stream (for desktop full screen view)
          // Find which display contains the window
          if (annotatedWindow?.bounds) {
            try {
              const displays = await this.desktopService.getDisplays();
              let targetDisplay: any = null;

              // Find the display that contains the window's center point
              const centerX = annotatedWindow.bounds.x + annotatedWindow.bounds.width / 2;
              const centerY = annotatedWindow.bounds.y + annotatedWindow.bounds.height / 2;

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
                  `✅ [DesktopType] Annotated desktop stream ${desktopStreamId} for display ${targetDisplay.id}`
                );
              }
            } catch (error) {
              console.warn('⚠️  [DesktopType] Failed to annotate desktop stream:', error);
            }
          }
        } catch (error) {
          console.warn('⚠️  [DesktopType] Failed to annotate live stream:', error);
        }
      }

      return successResult;
    } catch (error: any) {
      console.error(`❌ [DesktopType] Error:`, error);

      let errorMessage = error.message || ERROR_MESSAGES.TYPE_FAILED;

      // Provide more helpful error messages for common issues
      if (errorMessage.includes('timed out')) {
        errorMessage = `Typing timed out. The app may be unresponsive or the text contains unsupported characters.\n\n**Troubleshooting:**\n- Make sure ${args.appId || 'the app'} is running and responsive\n- Check if your text contains hex escape sequences (\\xNN) - these are not supported\n- Try simpler text first to verify the app is working`;
      } else if (errorMessage.includes('hex escape')) {
        errorMessage = `Text contains unsupported hex escape sequences (\\xNN).\n\n**Supported escape sequences:**\n- \\r for Enter\n- \\t for Tab\n- \\\\ for backslash\n- <Escape> for Escape key\n\nHex escapes cause AppleScript timeouts and cannot be used.`;
      }

      return this.formatErrorResult(errorMessage, {
        appId: args.appId,
        textLength: args.text?.length,
        delay: args.delay,
      });
    }
  }

  /**
   * Send Escape key to dismiss autocomplete popups
   */
  private async typeUsingBackgroundProcess(
    pid: number,
    segments: ReturnType<AppleScriptTextProcessor['splitTextWithSpecialKeys']>,
    delay: number
  ): Promise<void> {
    for (const segment of segments) {
      if (segment.type === 'text') {
        if (!segment.value) {
          continue;
        }
        const result = await this.desktopService.typeToProcess(pid, segment.value, {
          charDelayMs: delay,
        });
        if (!result.success) {
          throw new Error(result.error || 'Background typing failed');
        }
      } else if (segment.type === 'key') {
        const keyCode = segment.keyCode ?? 36;
        const modifierSet = segment.modifiers ?? [];
        const sendResult = await this.desktopService.sendKeyToProcess(pid, keyCode, {
          shift: modifierSet.includes('shift'),
          control: modifierSet.includes('control'),
          option: modifierSet.includes('option'),
          command: modifierSet.includes('command'),
        });
        if (!sendResult.success) {
          throw new Error(sendResult.error || `Failed to send ${segment.value} key`);
        }
        if (delay > 0) {
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }
  }

  /**
   * Send Escape key to dismiss autocomplete popups
   */
  private async sendEscapeKey(options: { appId?: string | null; pid?: number | null }): Promise<
    void
  > {
    const { appId, pid } = options;

    if (pid) {
      try {
        const result = await this.desktopService.sendKeyToProcess(pid, 53);
        if (result.success) {
          return;
        }
        console.warn(
          `⚠️  [DesktopType] Background Escape key failed: ${result.error || 'unknown error'}`
        );
      } catch (error) {
        console.warn('⚠️  [DesktopType] Failed to send Escape key in background:', error);
      }
    }

    if (!appId) {
      console.warn('⚠️  [DesktopType] Cannot send Escape key without a appId context');
      return;
    }

    try {
      await this.desktopService.pressKey({ key: 'escape', appId });
    } catch (error) {
      console.warn('⚠️  [DesktopType] Failed to send Escape key:', error);
    }
  }
}
