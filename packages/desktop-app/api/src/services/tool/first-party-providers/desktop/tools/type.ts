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
import { DisplayInfo } from '../../desktop/types';
import {
  isBackgroundInputAllowed,
  shouldAvoidForegroundFallback,
} from '../utils/background-input-whitelist';
import { dispatchDirectMacType } from '../utils/direct-macos-input';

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
    return `Type text into app window by bundle ID. windowId is optional - if omitted, types in the frontmost window. ${TYPING_TOOL_DESCRIPTION_TEMPLATE} Use dismissAutocomplete=true for IDEs, submit_command=true to press Enter. On macOS the tool avoids explicit focus by default by sending keyboard events to the target process; pass allowFocus=true to permit foreground fallback.`;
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

    // windowId is optional - if not provided, we'll use the frontmost window
    const normalizedWindowId = this.normalizeWindowId(args.windowId);
    if (args.windowId !== undefined && normalizedWindowId === undefined) {
      throw new Error('windowId must be a valid window identifier when provided');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Validate arguments
      this.validateArgs(args);

      // Auto-generate session context if not provided
      const normalizedContext = this.normalizeContext(context);

      const appId: string = args.appId;
      const submitCommand = args.submit_command === true;
      // Append \r to execute the command when submit_command is true
      const text =
        submitCommand && !args.text.endsWith('\\r') && !args.text.endsWith('\r')
          ? args.text + '\r'
          : args.text;
      const appIdNormalized = appId.trim().toLowerCase();
      const isDesktopTarget = appIdNormalized === 'desktop';
      const reason = extractReasonFromArgs(args, '');
      const delay = args.delay || 0;
      const dismissAutocomplete = args.dismissAutocomplete ?? false;
      const originalWindowId = args.windowId;
      const allowExplicitFocus = args.allowFocus === true || args.focus === true;
      const initiatedByUser =
        args?.initiatedBy === 'user' || args?.source === 'user' || args?.__userInitiated === true;

      const textProcessor = new AppleScriptTextProcessor();
      const processedText = textProcessor.process(text);

      if (isDesktopTarget) {
        return this.executeDesktopSurfaceType({
          text: processedText,
          rawText: text,
          delay,
          dismissAutocomplete,
          displayId: this.resolveDisplayId(args?.display ?? args?.displayId ?? args?.screenId),
          initiatedBy: initiatedByUser ? 'user' : args?.initiatedBy,
          reason,
          context,
        });
      }

      // Get app name for logging
      const appName = await this.getAppNameFromBundleId(appId);

      let normalizedWindowId = this.normalizeWindowId(originalWindowId);

      // If windowId not provided, get the frontmost window for this app
      if (normalizedWindowId === undefined) {
        const windows = await this.desktopService.getWindows(appId);
        if (!windows || windows.length === 0) {
          return this.formatErrorResult(`No windows found for ${appId}. Is the app open?`, {
            appId,
          });
        }
        // Use frontmost window (first in list) or first available
        const frontmost = windows.find(w => w.isFrontmost) ?? windows[0];
        normalizedWindowId = frontmost.id;
        console.log(
          `[DesktopType] No windowId provided, using frontmost window ${normalizedWindowId} for ${appId}`
        );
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

      const textSegments = textProcessor.splitTextWithSpecialKeys(text);

      let targetPid =
        typeof targetWindow?.ownerProcessId === 'number' && targetWindow.ownerProcessId > 0
          ? targetWindow.ownerProcessId
          : null;

      if (!targetPid) {
        targetPid = await this.desktopService.getPidByBundleId(appId);
      }

      const canUseBackgroundTyping =
        targetPid !== null &&
        targetPid > 0 &&
        isBackgroundInputAllowed({ appId, appName, action: 'type' });
      const avoidForegroundFallback =
        !initiatedByUser && shouldAvoidForegroundFallback({ appId, appName, action: 'type' });
      let method: string = this.desktopService.getAutomationMethod();
      let inputMode: 'background' | 'global_event' | 'direct' = 'global_event';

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
        if (avoidForegroundFallback) {
          throw new Error(
            `Background typing is required for ${appName}, but the current typing request cannot be delivered without foreground focus.`
          );
        }
        console.warn(
          '⚠️  [DesktopType] Background typing unavailable; evaluating direct/no-focus fallback.'
        );
        const foregroundType = async () => {
          if (process.platform === 'darwin' && !allowExplicitFocus) {
            await sendAutocompleteEscape('before');
            const dispatched = await dispatchDirectMacType(processedText, targetPid);
            if (!dispatched) {
              throw new Error('Direct macOS typing was not available');
            }
            await sendAutocompleteEscape('after');
            method = 'direct_macos_helper';
            inputMode = 'direct';
            console.log('✅ [DesktopType] Text typed through direct macOS helper');
            return;
          }

          try {
            await this.desktopService.focusWindow(
              appId,
              windowId,
              targetWindow?.ownerName || appName
            );
          } catch (focusError) {
            console.warn(
              `⚠️  [DesktopType] Focus attempt failed for ${appName}:`,
              focusError instanceof Error ? focusError.message : focusError
            );
          }

          await sendAutocompleteEscape('before');
          await this.desktopService.type(processedText, delay);
          await sendAutocompleteEscape('after');
          method = this.desktopService.getAutomationMethod();
          console.log(`✅ [DesktopType] Text typed using ${method}`);
        };

        if (initiatedByUser || (process.platform === 'darwin' && !allowExplicitFocus)) {
          await foregroundType();
        } else {
          await this.executeWithFocusPreservation(foregroundType);
        }
      }

      // Capture app frame after typing
      const source = initiatedByUser ? 'user' : 'automation';
      const postActionCapture = this.captureAppFrameAfterAction(context, {
        appId,
        windowId,
        appName,
        windowName: targetWindow?.title,
        captureMetadata: {
          source,
        },
      });
      if (initiatedByUser) {
        void postActionCapture;
      } else {
        await postActionCapture;
      }

      windowBounds = targetWindow?.bounds ?? windowBounds;

      const renderedInputMode = inputMode as string;
      const message =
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
        `**Input Mode:** ${
          renderedInputMode === 'background'
            ? 'Background (no focus change)'
            : renderedInputMode === 'direct'
              ? 'Direct macOS helper (no explicit focus)'
              : 'Foreground event stream'
        }\n` +
        (reason ? `**Reason:** ${reason}\n` : '') +
        `${delay > 0 ? `**Delay:** ${delay}ms per character\n` : ''}`;

      const actionMetadata = {
        appId,
        appName,
        windowId,
        windowTitle: targetWindow?.title,
        action: 'type',
        text,
        source,
        reason,
        inputMode,
      };

      const successResult = this.formatSuccessResult(message, {
        appId,
        appBundleId: appId,
        appName,
        text, // Add the actual text for annotation
        textLength: text.length,
        method,
        inputMode,
        source,
        delay,
        windowId: originalWindowId ?? windowId,
        windowBounds,
        windowTitle: targetWindow?.title,
        timestamp: new Date().toISOString(),
        desktopAppleBundleId: appId,
        toolReason: reason,
      });
      if (!successResult.metadata) {
        successResult.metadata = {};
      }
      Object.assign(successResult.metadata as Record<string, unknown>, actionMetadata);
      if (!successResult._meta) {
        successResult._meta = {};
      }
      Object.assign(successResult._meta as Record<string, unknown>, actionMetadata);

      (successResult.metadata as Record<string, unknown>).toolReason = reason;
      (successResult._meta as Record<string, unknown>).toolReason = reason;

      // Annotate both app and desktop live streams with the type action
      if (context?.agentId && context?.sessionId && appId) {
        try {
          const { deriveDesktopStreamId } =
            await import('../../../../provider/support/tool-event-service');
          const streamControllerService = container.resolve(LiveStreamControllerService);

          let annotatedWindow: any = null;
          if (windowId !== undefined) {
            try {
              annotatedWindow = await this.desktopService.getWindowById(windowId, appId);
            } catch (error) {
              console.warn('⚠️  [DesktopType] Failed to get target window:', error);
            }
          }

          const appStreamId = deriveDesktopStreamId(normalizedContext.sessionId, {
            appId,
            windowId,
            metadata: successResult._meta,
          });
          await streamControllerService.annotateStreamAction({
            agentId: normalizedContext.agentId,
            sessionId: normalizedContext.sessionId,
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
                const desktopStreamId = deriveDesktopStreamId(normalizedContext.sessionId, {
                  displayId: targetDisplay.id,
                  metadata: successResult._meta,
                });
                await streamControllerService.annotateStreamAction({
                  agentId: normalizedContext.agentId,
                  sessionId: normalizedContext.sessionId,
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

  private async executeDesktopSurfaceType(params: {
    text: string;
    rawText: string;
    delay: number;
    dismissAutocomplete: boolean;
    displayId?: string | number;
    reason?: string;
    initiatedBy?: string;
    context?: ToolExecutionContext;
  }): Promise<CallToolResult> {
    const { text, rawText, delay, dismissAutocomplete, displayId, reason, initiatedBy, context } =
      params;

    const requestedDisplayId = this.resolveDisplayId(displayId);
    let resolvedDisplayId = requestedDisplayId ?? '1';

    if (!requestedDisplayId) {
      try {
        const cursor = await this.desktopService.getCursorPosition();
        const displayFromCursor = await this.resolveDisplayIdForPoint(
          cursor.x,
          cursor.y,
          displayId
        );
        if (displayFromCursor) {
          resolvedDisplayId = displayFromCursor;
        }
      } catch (error) {
        console.debug('⚠️  [DesktopType] Failed to resolve desktop display from cursor:', error);
      }
    }

    const streamId = `display-${resolvedDisplayId}`;

    const sendAutocompleteEscape = async (phase: 'before' | 'after') => {
      if (!dismissAutocomplete) {
        return;
      }
      console.log(
        `⌨️  [DesktopType] Sending Escape ${phase === 'before' ? 'before' : 'after'} typing to dismiss autocomplete`
      );
      try {
        await this.sendEscapeKey({ appId: 'desktop' });
        await new Promise(resolve => setTimeout(resolve, 100));
      } catch (error: any) {
        console.warn(
          `⚠️  [DesktopType] Failed to send Escape ${phase} typing:`,
          error?.message || error
        );
      }
    };

    const source = initiatedBy === 'user' ? 'user' : 'automation';
    let method = this.desktopService.getAutomationMethod();

    await sendAutocompleteEscape('before');
    await this.desktopService.type(text, delay);
    await sendAutocompleteEscape('after');

    method = this.desktopService.getAutomationMethod();

    if (context?.agentId && context?.sessionId) {
      try {
        await this.desktopService.captureDesktopFrame({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId,
          displayId: resolvedDisplayId,
          label: `Desktop ${resolvedDisplayId}`,
          metadata: {
            source,
            action: 'type',
            appId: 'desktop',
            windowId: streamId,
            displayId: resolvedDisplayId,
            inputMode: 'global_event',
          },
        });
      } catch (error) {
        console.warn('⚠️  [DesktopType] Failed to capture desktop frame:', error);
      }
    }

    const actionMetadata = {
      action: 'type',
      appId: 'desktop',
      desktopAppleBundleId: 'desktop',
      source,
      reason,
      inputMode: 'global_event',
      windowId: streamId,
      textLength: rawText.length,
      displayId: resolvedDisplayId,
      display: resolvedDisplayId,
      screenId: resolvedDisplayId,
    };

    const result = this.formatSuccessResult(
      `Typed into desktop (${text.length} characters)\n\n` +
        `**Display:** ${resolvedDisplayId}\n` +
        `**Method:** ${method}\n` +
        (reason ? `**Reason:** ${reason}\n` : '') +
        `${delay > 0 ? `**Delay:** ${delay}ms per character\n` : ''}`,
      {
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
        text: rawText,
        textLength: rawText.length,
        method,
        inputMode: 'global_event',
        source,
        delay,
        windowId: streamId,
        displayId: resolvedDisplayId,
        display: resolvedDisplayId,
        screenId: resolvedDisplayId,
        timestamp: new Date().toISOString(),
      }
    );
    if (!result.metadata) {
      result.metadata = {};
    }
    Object.assign(result.metadata as Record<string, unknown>, actionMetadata);
    if (!result._meta) {
      result._meta = {};
    }
    Object.assign(result._meta as Record<string, unknown>, actionMetadata);

    (result._meta as Record<string, unknown>).toolReason =
      `Type ${rawText.length} characters on desktop`;

    return result;
  }

  private resolveDisplayId(value: unknown): string | undefined {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return String(Math.trunc(value));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed.length) {
        return undefined;
      }
      const normalized = trimmed.replace(/^display[:\-]?/i, '');
      const parsed = Number.parseInt(normalized, 10);
      return Number.isFinite(parsed) && parsed > 0 ? String(Math.trunc(parsed)) : undefined;
    }
    return undefined;
  }

  private async resolveDisplayIdForPoint(
    x?: number,
    y?: number,
    displayId?: string | number
  ): Promise<string> {
    const requestedDisplayId = this.resolveDisplayId(displayId);
    if (requestedDisplayId) {
      return requestedDisplayId;
    }

    const displays: DisplayInfo[] = await this.desktopService.getDisplays();
    if (!displays || displays.length === 0) {
      return '1';
    }

    if (typeof x === 'number' && typeof y === 'number') {
      const match = displays.find(display => {
        const bounds = display.bounds;
        return (
          x >= bounds.x &&
          x < bounds.x + bounds.width &&
          y >= bounds.y &&
          y < bounds.y + bounds.height
        );
      });
      if (match) {
        return match.id;
      }
    }

    const primary = displays.find(display => display.primary) ?? displays[0];
    return primary?.id ?? '1';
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
  private async sendEscapeKey(options: {
    appId?: string | null;
    pid?: number | null;
  }): Promise<void> {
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
