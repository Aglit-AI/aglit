import { CallToolResult, ExtendedJSONSchema, getToolSchema } from '@aglit-ai/types';
import { container, singleton } from 'tsyringe';

import {
  detectShellFlavor,
  quoteShellToken,
} from '../../../../core/terminal/terminal-shell-command';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ChangeDirectoryTool } from './change-directory-tool';
import { CloseTerminalTool } from './close-terminal';
import { OpenTerminalTool } from './open-terminal';
import { QueryTool } from './query-tool';
import { SnapshotTerminalTool } from './snapshot-terminal';
import { TypeTool } from './type-tool';
import { ViewTerminalTool } from './view-terminal';
import {
  applyTerminalReasonMetadata,
  extractReasonFromArgs,
  TERMINAL_SESSION_TOOL_ID,
} from './terminal-tool-utils';

type TerminalSessionAction =
  | 'open'
  | 'type'
  | 'list'
  | 'view'
  | 'snapshot'
  | 'close'
  | 'change_directory'
  | 'query';
type TerminalSessionRequestedAction = TerminalSessionAction | 'run_command';

function assertNever(x: never): never {
  throw new Error(`Unexpected terminal session action: ${x}`);
}

@singleton()
export class TerminalSessionTool {
  private readonly typeTool = new TypeTool();
  private readonly viewTool = new ViewTerminalTool();
  private readonly snapshotTool = new SnapshotTerminalTool();
  private readonly closeTool = new CloseTerminalTool();
  private readonly changeDirectoryTool = new ChangeDirectoryTool();
  private readonly queryTool = new QueryTool();

  get id(): string {
    return 'p1_terminal';
  }

  get name(): string {
    return 'p1_terminal';
  }

  get displayName(): string {
    return 'Terminal Session';
  }

  get description(): string {
    return 'Unified terminal session management. Actions: open, type, list, view, close.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return (
      getToolSchema(TERMINAL_SESSION_TOOL_ID)?.inputSchema ?? {
        type: 'object',
        properties: {},
        required: [],
      }
    );
  }

  get outputSchema(): ExtendedJSONSchema | undefined {
    return getToolSchema(TERMINAL_SESSION_TOOL_ID)?.outputSchema ?? undefined;
  }

  validateArgs(args: Record<string, unknown>): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    const action = args.action as TerminalSessionRequestedAction | undefined;
    if (
      !action ||
      ![
        'open',
        'type',
        'list',
        'view',
        'snapshot',
        'close',
        'change_directory',
        'query',
        'run_command',
      ].includes(action)
    ) {
      throw new Error(
        'action must be one of: open, type, list, view, snapshot, close, change_directory, query.'
      );
    }
    if (action === 'run_command') {
      if (typeof args.command !== 'string' || args.command.length === 0) {
        throw new Error('command is required and must be a non-empty string for query action.');
      }
    }
    if (action === 'change_directory') {
      if (typeof args.path !== 'string' || args.path.length === 0) {
        throw new Error(
          'path is required and must be a non-empty string for change_directory action.'
        );
      }
    }
    if (action === 'type') {
      if (typeof args.text !== 'string' || args.text.length === 0) {
        throw new Error('text is required and must be a non-empty string for type action.');
      }
      if (args.submit_command !== undefined && typeof args.submit_command !== 'boolean') {
        throw new Error('submit_command must be a boolean for type action when provided.');
      }
      if (args.submitCommand !== undefined && typeof args.submitCommand !== 'boolean') {
        throw new Error('submitCommand must be a boolean for type action when provided.');
      }
      if (
        typeof args.submit_command === 'boolean' &&
        typeof args.submitCommand === 'boolean' &&
        args.submit_command !== args.submitCommand
      ) {
        throw new Error('submit_command and submitCommand conflict for type action.');
      }
    }
    if (action === 'query') {
      if (typeof args.command !== 'string' || args.command.length === 0) {
        throw new Error('command is required and must be a non-empty string for query action.');
      }
    }
    if (
      args.windowId !== undefined &&
      typeof args.windowId !== 'string' &&
      typeof args.windowId !== 'number'
    ) {
      throw new Error('windowId must be a string or number when provided.');
    }
    if (
      args.close_all_for_session !== undefined &&
      typeof args.close_all_for_session !== 'boolean'
    ) {
      throw new Error('close_all_for_session must be a boolean when provided.');
    }
  }

  private normalizeTypeArgs(args: Record<string, any>): Record<string, any> {
    const normalized = { ...args };
    if (
      typeof normalized.submit_command !== 'boolean' &&
      typeof normalized.submitCommand === 'boolean'
    ) {
      normalized.submit_command = normalized.submitCommand;
    }
    if (typeof normalized.submit_command !== 'boolean') {
      normalized.submit_command = true;
    }
    if ('submitCommand' in normalized) {
      delete normalized.submitCommand;
    }
    return normalized;
  }

  private normalizeRunCommandArgs(
    terminalService: TerminalService,
    args: Record<string, any>
  ): Record<string, any> {
    const normalized = { ...args };
    const rawCommand = typeof normalized.command === 'string' ? normalized.command.trim() : '';
    const rawPath = typeof normalized.path === 'string' ? normalized.path.trim() : '';

    if (!rawPath) {
      return normalized;
    }

    const sessionShell = (() => {
      const windowId =
        typeof normalized.windowId === 'string' || typeof normalized.windowId === 'number'
          ? String(normalized.windowId)
          : '';
      if (!windowId) {
        return undefined;
      }
      return terminalService.getSession(windowId)?.shell;
    })();

    const shellFlavor = detectShellFlavor(sessionShell, process.platform);
    const quotedPath = quoteShellToken(rawPath, shellFlavor);
    normalized.command = `cd ${quotedPath} && ${rawCommand}`;
    delete normalized.path;
    return normalized;
  }

  private normalizeViewArgs(args: Record<string, any>): Record<string, any> {
    const normalized = { ...args };
    if (typeof normalized.windowId === 'number') {
      normalized.windowId = String(normalized.windowId);
    }
    return normalized;
  }

  private listSessionTerminalIds(
    terminalService: TerminalService,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): CallToolResult {
    const reason = extractReasonFromArgs(args, 'List terminal window IDs');
    const contextSessionId =
      typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
        ? context.sessionId.trim()
        : '';
    const argsSessionId =
      typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
        ? args.sessionId.trim()
        : '';
    const sessionId = contextSessionId || argsSessionId;

    if (!sessionId) {
      const missingSessionResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'sessionId is required to list terminal window IDs. Provide tool context with sessionId.',
          },
        ],
        isError: true,
        _meta: {
          toolId: TERMINAL_SESSION_TOOL_ID,
          action: 'list',
        },
      };
      return applyTerminalReasonMetadata(missingSessionResult, reason, 'list', {
        toolId: TERMINAL_SESSION_TOOL_ID,
      });
    }

    const terminalIds = terminalService.getTerminalIds(sessionId);
    const responseText =
      terminalIds.length > 0
        ? `Terminal window IDs for session \`${sessionId}\`:\n${terminalIds.map(id => `- \`${id}\``).join('\n')}`
        : `No terminal window IDs found for session \`${sessionId}\`.`;

    const result: CallToolResult = {
      content: [{ type: 'text', text: responseText }],
      isError: false,
      _meta: {
        toolId: TERMINAL_SESSION_TOOL_ID,
        action: 'list',
        sessionId,
        terminalIds,
        terminalCount: terminalIds.length,
      },
    };
    return applyTerminalReasonMetadata(result, reason, 'list', {
      toolId: TERMINAL_SESSION_TOOL_ID,
    });
  }

  async execute(
    terminalService: TerminalService,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    this.validateArgs(args);

    const { action: rawAction, ...rest } = args;
    const action = rawAction === 'run_command' ? 'query' : (rawAction as TerminalSessionAction);
    let result: CallToolResult;

    switch (action) {
      case 'open': {
        const openTool = container.resolve(OpenTerminalTool);
        const { command, ...openArgs } = rest;
        const openResult = await openTool.execute(terminalService, openArgs, context);
        const commandText = typeof command === 'string' ? command : '';
        if (openResult.isError || commandText.length === 0) {
          result = openResult;
          break;
        }

        const openMeta = (openResult._meta ?? {}) as Record<string, any>;
        const windowId =
          typeof openMeta.windowId === 'string'
            ? openMeta.windowId
            : typeof openMeta.result?.windowId === 'string'
              ? openMeta.result.windowId
              : '';
        if (!windowId) {
          result = {
            ...openResult,
            content: [
              ...(Array.isArray(openResult.content) ? openResult.content : []),
              {
                type: 'text',
                text: 'The terminal was opened, but its command was not submitted because no terminal window ID was returned.',
              },
            ],
            isError: true,
          };
          break;
        }

        const commandResult = await this.typeTool.execute(
          terminalService,
          this.normalizeTypeArgs({
            ...openArgs,
            windowId,
            text: commandText,
            submit_command: true,
          }),
          context
        );
        const commandMeta = (commandResult._meta ?? {}) as Record<string, any>;
        result = {
          ...commandResult,
          content: [
            ...(Array.isArray(openResult.content) ? openResult.content : []),
            ...(Array.isArray(commandResult.content) ? commandResult.content : []),
          ],
          _meta: {
            ...openMeta,
            commandResult: commandMeta.result ?? commandMeta,
            commandSubmitted: commandResult.isError !== true,
            action: 'open',
            result: {
              ...(openMeta.result && typeof openMeta.result === 'object' ? openMeta.result : {}),
              commandSubmitted: commandResult.isError !== true,
            },
          },
        };
        break;
      }
      case 'type':
        result = await this.typeTool.execute(
          terminalService,
          this.normalizeTypeArgs(rest),
          context
        );
        break;
      case 'list': {
        result = this.listSessionTerminalIds(terminalService, rest, context);
        break;
      }
      case 'view': {
        result = await this.viewTool.execute(
          terminalService,
          this.normalizeViewArgs(rest),
          context
        );
        break;
      }
      case 'snapshot': {
        result = await this.snapshotTool.execute(
          terminalService,
          this.normalizeViewArgs(rest),
          context
        );
        break;
      }
      case 'close':
        result = await this.closeTool.execute(terminalService, rest, context);
        break;
      case 'change_directory':
        result = await this.changeDirectoryTool.execute(terminalService, rest, context);
        break;
      case 'query':
        result = await this.queryTool.execute(
          terminalService,
          rawAction === 'run_command' ? this.normalizeRunCommandArgs(terminalService, rest) : rest,
          context
        );
        break;
      default:
        assertNever(action);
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
