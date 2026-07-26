import { CallToolResult } from '@aglit-ai/types';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import { DesktopClickTool } from './click';
import { DragTool } from './drag';
import { GetCursorPositionTool } from './get-cursor-position';
import { MoveCursorTool } from './move-cursor';
import { DesktopScrollTool } from './scroll';
import { DesktopKeyTool } from './key';
import { DesktopTypeTool } from './type';

type DesktopInputAction =
  | 'click'
  | 'key'
  | 'type'
  | 'scroll'
  | 'drag'
  | 'move_cursor'
  | 'get_cursor_position';

function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

const normalizeAppId = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const extractMetaPayload = (result: CallToolResult): Record<string, any> => {
  const meta = (result._meta ?? {}) as Record<string, any>;
  if (meta.data && typeof meta.data === 'object') {
    return meta.data as Record<string, any>;
  }
  return meta;
};

const attachResult = (result: CallToolResult, payload: Record<string, any>): CallToolResult => {
  if (result.isError) {
    return result;
  }
  const meta = (result._meta ?? {}) as Record<string, any>;
  return {
    ...result,
    _meta: {
      ...meta,
      result: payload,
    },
  };
};

export class DesktopInputTool extends BaseDesktopTool {
  private readonly clickTool: DesktopClickTool;
  private readonly keyTool: DesktopKeyTool;
  private readonly typeTool: DesktopTypeTool;
  private readonly scrollTool: DesktopScrollTool;
  private readonly dragTool: DragTool;
  private readonly moveCursorTool: MoveCursorTool;
  private readonly cursorPositionTool: GetCursorPositionTool;

  constructor(desktopService: DesktopService) {
    super(desktopService);
    this.clickTool = new DesktopClickTool(desktopService);
    this.keyTool = new DesktopKeyTool(desktopService);
    this.typeTool = new DesktopTypeTool(desktopService);
    this.scrollTool = new DesktopScrollTool(desktopService);
    this.dragTool = new DragTool(desktopService);
    this.moveCursorTool = new MoveCursorTool(desktopService);
    this.cursorPositionTool = new GetCursorPositionTool(desktopService);
  }

  get id(): string {
    return 'p1_desktop_input';
  }

  get name(): string {
    return 'p1_desktop_input';
  }

  get displayName(): string {
    return 'Desktop Input';
  }

  get description(): string {
    return 'Perform desktop input actions. Actions: click, key, type, scroll, drag, move_cursor, get_cursor_position.';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  validateArgs(args: any): void {
    const action = args?.action as DesktopInputAction | undefined;
    if (!action) {
      throw new Error('action is required');
    }
    if (
      args?.allowFocus !== undefined ||
      args?.focus !== undefined ||
      args?.skipFocus !== undefined
    ) {
      throw new Error(
        'Desktop input cannot request or configure focus; use the explicit desktop focus action first only when the user requested activation'
      );
    }
    // Read-only cursor lookup is the sole untargeted input action.
    if (
      action !== 'get_cursor_position' &&
      !normalizeAppId(args?.appId) &&
      this.normalizeWindowId(args?.windowId) === undefined
    ) {
      throw new Error('appId is required');
    }
    if (
      action !== 'get_cursor_position' &&
      normalizeAppId(args?.appId)?.toLowerCase() !== 'desktop' &&
      this.normalizeWindowId(args?.windowId) === undefined
    ) {
      throw new Error('windowId is required for targeted app input');
    }
  }

  private async resolveWindowScopedAppId(args: Record<string, any>): Promise<Record<string, any>> {
    if (normalizeAppId(args?.appId)) {
      return args;
    }
    const normalizedWindowId = this.normalizeWindowId(args?.windowId);
    if (normalizedWindowId === undefined) {
      return args;
    }
    const targetWindow = await this.desktopService.getWindowById(normalizedWindowId);
    const resolvedAppId = normalizeAppId(targetWindow?.appId);
    if (!resolvedAppId) {
      return args;
    }
    return {
      ...args,
      appId: resolvedAppId,
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    this.validateArgs(args);
    const resolvedArgs = await this.resolveWindowScopedAppId(args);
    const action = resolvedArgs.action as DesktopInputAction;

    switch (action) {
      case 'click': {
        const clickResult = await this.clickTool.execute(
          { ...resolvedArgs, action: undefined },
          context
        );
        const meta = extractMetaPayload(clickResult);
        return attachResult(clickResult, {
          success: !clickResult.isError,
          operation: 'clicked',
          x: meta.x ?? resolvedArgs.x ?? undefined,
          y: meta.y ?? resolvedArgs.y ?? undefined,
          screenshotPath: meta.screenshotPath ?? undefined,
        });
      }

      case 'key': {
        const keyResult = await this.keyTool.execute(
          { ...resolvedArgs, action: undefined },
          context
        );
        const meta = extractMetaPayload(keyResult);
        return attachResult(keyResult, {
          success: !keyResult.isError,
          operation: 'keyed',
          keys:
            meta.keys ?? resolvedArgs.keys ?? (resolvedArgs.key ? [resolvedArgs.key] : undefined),
          event: meta.event ?? resolvedArgs.event ?? 'press',
        });
      }

      case 'type': {
        const typeResult = await this.typeTool.execute(
          { ...resolvedArgs, action: undefined },
          context
        );
        const meta = extractMetaPayload(typeResult);
        return attachResult(typeResult, {
          success: !typeResult.isError,
          operation: 'typed',
          typed: meta.typed ?? resolvedArgs.text ?? undefined,
        });
      }

      case 'scroll': {
        const scrollResult = await this.scrollTool.execute(
          { ...resolvedArgs, action: undefined },
          context
        );
        const meta = extractMetaPayload(scrollResult);
        return attachResult(scrollResult, {
          success: !scrollResult.isError,
          operation: 'scrolled',
          direction: meta.direction ?? resolvedArgs.direction ?? undefined,
          amount: meta.amount ?? resolvedArgs.amount ?? undefined,
        });
      }

      case 'drag': {
        const dragResult = await this.dragTool.execute({ ...resolvedArgs, action: undefined });
        const meta = extractMetaPayload(dragResult);
        return attachResult(dragResult, {
          success: !dragResult.isError,
          operation: 'dragged',
          startX: meta.startX ?? resolvedArgs.startX ?? undefined,
          startY: meta.startY ?? resolvedArgs.startY ?? undefined,
          endX: meta.endX ?? resolvedArgs.endX ?? undefined,
          endY: meta.endY ?? resolvedArgs.endY ?? undefined,
        });
      }

      case 'move_cursor': {
        const moveResult = await this.moveCursorTool.execute(
          {
            ...resolvedArgs,
            action: undefined,
          },
          context
        );
        const meta = extractMetaPayload(moveResult);
        return attachResult(moveResult, {
          success: !moveResult.isError,
          operation: 'moved_cursor',
          x: meta.x ?? resolvedArgs.x ?? undefined,
          y: meta.y ?? resolvedArgs.y ?? undefined,
        });
      }

      case 'get_cursor_position': {
        const posResult = await this.cursorPositionTool.execute({});
        const meta = extractMetaPayload(posResult);
        return attachResult(posResult, {
          success: !posResult.isError,
          operation: 'cursor_position',
          x: meta.x ?? undefined,
          y: meta.y ?? undefined,
        });
      }

      default:
        return assertNever(action);
    }
  }
}
