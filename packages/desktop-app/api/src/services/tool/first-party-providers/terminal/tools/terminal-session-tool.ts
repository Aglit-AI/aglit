import { CallToolResult, ExtendedJSONSchema, getToolSchema } from '@aglit-ai/types';
import { container, singleton } from 'tsyringe';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { CloseTerminalTool } from './close-terminal';
import { OpenTerminalTool } from './open-terminal';
import { TypeTool } from './type-tool';
import { ViewTerminalTool } from './view-terminal';
import { TERMINAL_SESSION_TOOL_ID } from './terminal-tool-utils';

type TerminalSessionAction = 'open' | 'type' | 'list' | 'close';

@singleton()
export class TerminalSessionTool {
  private readonly typeTool = new TypeTool();
  private readonly viewTool = new ViewTerminalTool();
  private readonly closeTool = new CloseTerminalTool();

  get id(): string {
    return 'p1_terminal_session';
  }

  get name(): string {
    return 'p1_terminal_session';
  }

  get displayName(): string {
    return 'Terminal Session';
  }

  get description(): string {
    return 'Unified terminal session management. Actions: open, type, list, close.';
  }

  get autoExecute(): string[] {
    return ['open', 'list'];
  }

  get inputSchema(): ExtendedJSONSchema {
    return getToolSchema(TERMINAL_SESSION_TOOL_ID)?.inputSchema ?? {
      type: 'object',
      properties: {},
      required: [],
    };
  }

  get outputSchema(): ExtendedJSONSchema | undefined {
    return getToolSchema(TERMINAL_SESSION_TOOL_ID)?.outputSchema ?? undefined;
  }

  validateArgs(args: Record<string, unknown>): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    const action = args.action as TerminalSessionAction | undefined;
    if (!action || !['open', 'type', 'list', 'close'].includes(action)) {
      throw new Error('action must be one of: open, type, list, close.');
    }
    if (action === 'type') {
      if (typeof args.text !== 'string' || args.text.length === 0) {
        throw new Error('text is required and must be a non-empty string for type action.');
      }
      if (typeof args.submit_command !== 'boolean') {
        throw new Error('submit_command must be a boolean for type action.');
      }
    }
    if (args.windowId !== undefined && typeof args.windowId !== 'string' && typeof args.windowId !== 'number') {
      throw new Error('windowId must be a string or number when provided.');
    }
    if (
      args.close_all_for_session !== undefined &&
      typeof args.close_all_for_session !== 'boolean'
    ) {
      throw new Error('close_all_for_session must be a boolean when provided.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    this.validateArgs(args);

    const { action, ...rest } = args;
    let result: CallToolResult;

    switch (action as TerminalSessionAction) {
      case 'open': {
        const openTool = container.resolve(OpenTerminalTool);
        result = await openTool.execute(terminalService, rest, context);
        break;
      }
      case 'type':
        result = await this.typeTool.execute(terminalService, rest, context);
        break;
      case 'list': {
        const listArgs: Record<string, any> = { ...rest };
        const hasWindowId =
          typeof listArgs.windowId === 'string'
            ? listArgs.windowId.trim().length > 0
            : typeof listArgs.windowId === 'number';
        if (!hasWindowId) {
          listArgs.listSessions = true;
        }
        result = await this.viewTool.execute(terminalService, listArgs, context);
        break;
      }
      case 'close':
        result = await this.closeTool.execute(terminalService, rest, context);
        break;
      default:
        result = {
          content: [
            {
              type: 'text',
              text: `Invalid terminal session action: ${action}`,
            },
          ],
          isError: true,
        };
        break;
    }

    const meta = (result._meta ?? {}) as Record<string, unknown>;
    meta.toolId = TERMINAL_SESSION_TOOL_ID;
    if (!meta.action) {
      meta.action = action;
    }
    result._meta = meta;

    return result;
  }
}
