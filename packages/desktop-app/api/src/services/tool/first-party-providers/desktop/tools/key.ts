import { CallToolResult } from '@aglit-ai/types';
import { DesktopKeyAction, DesktopService } from '../../../../core/desktop-automation-service';
import { KeyModifierState } from '../platforms/IDesktopAutomation';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

const KEY_ACTION_VALUES = new Set(['press', 'tap', 'down', 'up']);

const normalizeKeyAction = (value: unknown): DesktopKeyAction => {
  if (value === undefined || value === null || value === '') {
    return 'press';
  }
  if (typeof value !== 'string') {
    throw new Error('event must be one of: press, tap, down, up');
  }
  const normalized = value.trim().toLowerCase();
  if (!KEY_ACTION_VALUES.has(normalized)) {
    throw new Error('event must be one of: press, tap, down, up');
  }
  return normalized === 'tap' ? 'press' : (normalized as DesktopKeyAction);
};

const normalizeModifiers = (value: unknown): KeyModifierState | undefined => {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'object') {
    throw new Error('modifiers must be an object');
  }
  const raw = value as Record<string, unknown>;
  const normalized: KeyModifierState = {};
  const assignIfBoolean = (name: keyof KeyModifierState) => {
    if (raw[name] === undefined) {
      return;
    }
    if (typeof raw[name] !== 'boolean') {
      throw new Error(`modifiers.${name} must be a boolean`);
    }
    normalized[name] = raw[name] as boolean;
  };

  assignIfBoolean('shift');
  assignIfBoolean('control');
  assignIfBoolean('option');
  assignIfBoolean('command');

  if (
    normalized.shift === undefined &&
    normalized.control === undefined &&
    normalized.option === undefined &&
    normalized.command === undefined
  ) {
    return undefined;
  }

  return normalized;
};

const normalizeKeys = (args: Record<string, any>): string[] => {
  const hasKey = typeof args.key === 'string' && args.key.trim().length > 0;
  const hasKeys = Array.isArray(args.keys);

  if (hasKey && hasKeys) {
    throw new Error('Provide either key or keys, not both');
  }

  if (hasKey) {
    return [String(args.key).trim().toLowerCase()];
  }

  if (hasKeys) {
    const values = (args.keys as unknown[]).map(entry => {
      if (typeof entry !== 'string') {
        throw new Error('keys must be an array of strings');
      }
      const normalized = entry.trim().toLowerCase();
      if (!normalized) {
        throw new Error('keys cannot contain empty values');
      }
      return normalized;
    });
    if (values.length === 0) {
      throw new Error('keys must include at least one key');
    }
    return values;
  }

  throw new Error('key or keys is required');
};

/**
 * Key tool - sends key press/down/up actions, including multi-key chords.
 */
export class DesktopKeyTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_key';
  }

  get name(): string {
    return 'p1_desktop_key';
  }

  get displayName(): string {
    return 'Send Key Input';
  }

  get description(): string {
    return 'Send keyboard events. Supports press/down/up, key chords (keys array), optional modifiers, and optional holdMs for press.';
  }

  get shortDescription(): string {
    return 'Send key events';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  validateArgs(args: any): void {
    if (!args.appId || typeof args.appId !== 'string' || args.appId.trim().length === 0) {
      throw new Error('appId is required and must be a string');
    }

    normalizeKeys(args);
    const action = normalizeKeyAction(args.event);
    normalizeModifiers(args.modifiers);

    const normalizedWindowId = this.normalizeWindowId(args.windowId);
    if (args.windowId !== undefined && normalizedWindowId === undefined) {
      throw new Error('windowId must be a valid window identifier when provided');
    }

    if (args.holdMs !== undefined) {
      if (typeof args.holdMs !== 'number' || !Number.isFinite(args.holdMs)) {
        throw new Error('holdMs must be a finite number');
      }
      if (args.holdMs < 0 || args.holdMs > 10000) {
        throw new Error('holdMs must be between 0 and 10000 milliseconds');
      }
      if (action !== 'press') {
        throw new Error('holdMs is only supported for press/tap events');
      }
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const normalizedContext = this.normalizeContext(context);
      const appId = String(args.appId).trim();
      const normalizedAppId = appId.toLowerCase();
      const isDesktopTarget = normalizedAppId === 'desktop';
      const keys = normalizeKeys(args);
      const event = normalizeKeyAction(args.event);
      const modifiers = normalizeModifiers(args.modifiers);
      const holdMs =
        event === 'press' && args.holdMs !== undefined ? Math.round(args.holdMs) : undefined;
      const originalWindowId = args.windowId;
      const initiatedByUser =
        args?.initiatedBy === 'user' || args?.source === 'user' || args?.__userInitiated === true;

      const appName = isDesktopTarget ? 'Desktop' : await this.getAppNameFromBundleId(appId);

      let windowId = this.normalizeWindowId(originalWindowId);
      let targetWindow = null as Awaited<ReturnType<DesktopService['getWindowById']>>;

      if (!isDesktopTarget) {
        if (windowId === undefined) {
          const windows = await this.desktopService.getWindows(appId);
          if (!windows || windows.length === 0) {
            return this.formatErrorResult(`No windows found for ${appId}. Is the app open?`, {
              appId,
            });
          }
          const frontmost = windows.find(w => w.isFrontmost) ?? windows[0];
          windowId = frontmost.id;
        }

        targetWindow = await this.desktopService.getWindowById(windowId!, appId);
        if (!targetWindow) {
          return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
            appId,
            appName,
            windowId: originalWindowId ?? windowId,
          });
        }
      }

      let focusAttempted = false;
      let focusSucceeded = false;

      const keyAction = async () => {
        if (!isDesktopTarget && targetWindow && windowId !== undefined) {
          focusAttempted = true;
          try {
            focusSucceeded = await this.desktopService.focusWindow(
              appId,
              windowId,
              targetWindow.ownerName || appName
            );
          } catch (focusError) {
            console.warn(
              `⚠️  [DesktopKey] Focus attempt failed for ${appName}:`,
              focusError instanceof Error ? focusError.message : focusError
            );
          }
        }

        await this.desktopService.sendKeyAction({
          keys,
          action: event,
          holdMs,
          modifiers,
        });
      };

      if (isDesktopTarget) {
        await keyAction();
      } else if (initiatedByUser) {
        await keyAction();
      } else {
        await this.executeWithFocusPreservation(keyAction);
      }

      if (!isDesktopTarget && windowId !== undefined && targetWindow) {
        const postActionCapture = this.captureAppFrameAfterAction(context, {
          appId,
          windowId,
          appName,
          windowName: targetWindow.title,
        });
        if (initiatedByUser) {
          void postActionCapture;
        } else {
          await postActionCapture;
        }
      }

      const source = initiatedByUser ? 'user' : 'automation';
      const metadata = {
        action: 'key',
        appId,
        appName,
        keys,
        event,
        holdMs,
        modifiers,
        focusAttempted,
        focusSucceeded,
        method: this.desktopService.getAutomationMethod(),
        inputMode: 'foreground',
        windowId: originalWindowId ?? windowId,
        windowTitle: targetWindow?.title,
        timestamp: new Date().toISOString(),
      };

      return this.formatSuccessResult(
        `Key event sent to ${appName}${
          originalWindowId
            ? ` (window ${originalWindowId})`
            : windowId
              ? ` (window ${windowId})`
              : ''
        }\n\n` +
          `**Keys:** ${keys.join(' + ')}\n` +
          `**Event:** ${event}\n` +
          (holdMs !== undefined ? `**Hold:** ${holdMs}ms\n` : '') +
          `**Method:** ${this.desktopService.getAutomationMethod()}\n` +
          `**Focus:** ${
            !focusAttempted
              ? 'Not requested'
              : focusSucceeded
                ? 'Brought window to foreground before key input'
                : 'Failed to focus window before key input'
          }`,
        metadata,
        {
          action: event === 'press' ? 'key_press' : event === 'down' ? 'key_down' : 'key_up',
          source,
          appId,
          windowId,
        }
      );
    } catch (error: any) {
      console.error('❌ [DesktopKey] Error:', error);
      return this.formatErrorResult(error.message || 'Key action failed', {
        appId: args.appId,
        key: args.key,
        keys: args.keys,
        event: args.event,
      });
    }
  }
}
