import { FileTransferTool } from './file-transfer-tool';
import { CallToolResult, getToolSchema, ExtendedJSONSchema, Provider } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import type { FileToolInterface } from '../file-provider';

// Import existing tool implementations to delegate to
import { ImageAnalysisTool } from './file-image-analysis-tool';
import { ImageToTextTool } from './file-image-to-text-tool';
import { FileDeleteTool } from './file-delete';
import { FileOpenTool } from './file-open-tool';
import { FilePatchTool } from './file-patch-tool';
import { FileRevertTool } from './file-revert-tool';
import { FileSearchTool } from './file-search-tool';
import { FileUpdateTool } from './file-update-tool';
import { FileWriteTool } from './file-write-tool';
import { SessionWriteTool } from './session-write-tool';
import { ViewFileTool } from './view-file';

type CanonicalFileAction =
  | 'transfer'
  | 'view'
  | 'write'
  | 'update'
  | 'delete'
  | 'image_analyze'
  | 'image_to_text'
  | 'search'
  | 'search_paths'
  | 'search_content'
  | 'open'
  | 'patch'
  | 'session_write'
  | 'revert';

const INTERNAL_ARGUMENTS = new Set([
  '__userInitiated',
  'x_aglit_ai_tool_reason',
  'x_aglit_ai_risk_score',
  'x_aglit_ai_set_chat_title',
]);

const ACTION_ARGUMENTS: Record<CanonicalFileAction, ReadonlySet<string>> = {
  transfer: new Set(['action', 'employee_id', 'task_id', 'target_session_id', 'source_path', 'asset_name']),
  view: new Set([
    'action',
    'file_path',
    'start_line',
    'end_line',
    'max_lines',
    'windowId',
    'open_in_ide',
  ]),
  write: new Set([
    'action',
    'file_path',
    'content',
    'allow_destructive_overwrite',
    'expected_current_sha256',
    'expected_current_line_count',
  ]),
  update: new Set([
    'action',
    'file_path',
    'content',
    'old_string',
    'new_string',
    'replace_all',
    'expected_replacements',
    'line_numbers',
    'start_line',
    'end_line',
    'mode',
    'windowId',
    'open_in_ide',
    'allow_full_file_replacement',
    'allow_destructive_change',
    'expected_current_sha256',
    'expected_current_line_count',
  ]),
  delete: new Set(['action', 'file_path']),
  image_analyze: new Set(['action', 'file_path', 'query', 'windowId', 'provider', 'model']),
  image_to_text: new Set(['action', 'file_path']),
  search: new Set([
    'action',
    'pattern',
    'file_pattern',
    'path',
    'glob',
    'type',
    'case_sensitive',
    'max_results',
    'offset',
    'context_lines',
    'hidden',
    'windowId',
  ]),
  search_paths: new Set([
    'action',
    'file_pattern',
    'path',
    'case_sensitive',
    'max_results',
    'offset',
    'hidden',
    'windowId',
  ]),
  search_content: new Set([
    'action',
    'pattern',
    'path',
    'glob',
    'type',
    'case_sensitive',
    'max_results',
    'offset',
    'context_lines',
    'hidden',
    'windowId',
  ]),
  open: new Set(['action', 'file_path']),
  patch: new Set(['action', 'patch', 'windowId', 'open_in_ide']),
  session_write: new Set(['action', 'file_path', 'content']),
  revert: new Set([
    'action',
    'file_path',
    'target_content',
    'target_event_id',
    'target_timestamp',
    'allow_destructive_revert',
    'expected_current_sha256',
    'target_sha256',
  ]),
};

function assertNever(x: never): never {
  throw new Error(`Unexpected file action: ${x}`);
}

/**
 * Consolidated file tool that routes actions to existing implementations.
 * Actions: view, write, update, delete, image_analyze, image_to_text, search
 */
export class FileTool implements FileToolInterface {
  // Delegate tools
  private transferTool = new FileTransferTool();
  private viewTool = new ViewFileTool();
  private writeTool = new FileWriteTool();
  private updateTool = new FileUpdateTool();
  private deleteTool = new FileDeleteTool();
  private imageAnalyzeTool = new ImageAnalysisTool();
  private imageToTextTool = new ImageToTextTool();
  private searchTool = new FileSearchTool();
  private openTool = new FileOpenTool();
  private patchTool = new FilePatchTool();
  private sessionWriteTool = new SessionWriteTool();
  private revertTool = new FileRevertTool();

  get id(): string {
    return 'p1_file';
  }

  get name(): string {
    return 'p1_file';
  }

  get displayName(): string {
    return 'File';
  }

  get description(): string {
    return 'Unified file operations tool. Use action parameter for view, write, update, patch, revert, delete, image_analyze, image_to_text, search, search_paths, search_content, open, or session_write.';
  }

  get inputSchema(): ExtendedJSONSchema {
    const schema = getToolSchema('p1_file')?.inputSchema;
    return schema ?? { type: 'object', properties: {}, required: [] };
  }

  get outputSchema(): ExtendedJSONSchema | undefined {
    return getToolSchema('p1_file')?.outputSchema ?? undefined;
  }

  async execute(
    terminalService: TerminalService,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return this.createErrorResult('arguments must be an object');
    }
    const action = this.resolveAction(args.action);

    if (!action) {
      if (typeof args?.action === 'string' && args.action.trim()) {
        return this.createErrorResult(`unsupported action: ${args.action}`);
      }
      return this.createErrorResult('action is required');
    }

    const unknownArguments = Object.keys(args).filter(
      key => !ACTION_ARGUMENTS[action].has(key) && !INTERNAL_ARGUMENTS.has(key)
    );
    if (unknownArguments.length > 0) {
      return this.createErrorResult(
        `Unknown argument${unknownArguments.length === 1 ? '' : 's'} for action="${action}": ${unknownArguments.join(
          ', '
        )}. Use the canonical generated schema field names exactly.`
      );
    }

    const normalizedArgs = this.normalizeArgsForAction(action, args, context);

    try {
      switch (action) {
        case 'transfer':
          return await this.transferTool.execute(terminalService, normalizedArgs, context);
        case 'view':
          return await this.viewTool.execute(terminalService, normalizedArgs, context);

        case 'write':
          return await this.writeTool.execute(terminalService, normalizedArgs, context);

        case 'update':
          return await this.updateTool.execute(terminalService, normalizedArgs, context);

        case 'delete':
          return await this.deleteTool.execute(terminalService, normalizedArgs, context);

        case 'image_analyze':
          return await this.imageAnalyzeTool.execute(terminalService, normalizedArgs, context);

        case 'image_to_text':
          return await this.imageToTextTool.execute(terminalService, normalizedArgs, context);

        case 'search':
        case 'search_paths':
        case 'search_content':
          return await this.searchTool.execute(terminalService, normalizedArgs, context);

        case 'open':
          return await this.openTool.execute(terminalService, normalizedArgs, context);

        case 'patch':
          return await this.patchTool.execute(terminalService, normalizedArgs, context);

        case 'session_write':
          return await this.sessionWriteTool.execute(terminalService, normalizedArgs, context);

        case 'revert':
          return await this.revertTool.execute(terminalService, normalizedArgs, context);

        default:
          return assertNever(action);
      }
    } catch (error) {
      return this.createErrorResult(`File operation failed: ${error}`);
    }
  }

  getToolPreview(
    terminalService: TerminalService,
    args: Record<string, any>,
    sessionId?: string
  ): Record<string, any> | null {
    const action = this.resolveAction(args.action);
    if (!action) {
      return null;
    }
    const unknownArguments = Object.keys(args).filter(
      key => !ACTION_ARGUMENTS[action].has(key) && !INTERNAL_ARGUMENTS.has(key)
    );
    if (unknownArguments.length > 0) {
      return null;
    }
    const normalizedArgs = this.normalizeArgsForAction(action, args);

    // Helper to get preview from a tool that may or may not implement getToolPreview
    const getPreview = (tool: any) =>
      typeof tool.getToolPreview === 'function'
        ? tool.getToolPreview(terminalService, normalizedArgs, sessionId)
        : null;

    // Delegate to the appropriate tool's preview if available
    switch (action) {
      case 'transfer':
        return { action: 'transfer', sourcePath: args.source_path, assetName: args.asset_name, employeeId: args.employee_id, taskId: args.task_id };
      case 'view':
        return getPreview(this.viewTool);
      case 'write':
        return getPreview(this.writeTool);
      case 'update':
        return getPreview(this.updateTool);
      case 'delete':
        return getPreview(this.deleteTool);
      case 'image_analyze':
        return getPreview(this.imageAnalyzeTool);
      case 'image_to_text':
        return getPreview(this.imageToTextTool);
      case 'search':
      case 'search_paths':
      case 'search_content':
        return getPreview(this.searchTool);
      case 'open':
        return getPreview(this.openTool);
      case 'patch':
        return getPreview(this.patchTool);
      case 'session_write':
        return getPreview(this.sessionWriteTool);
      case 'revert':
        return getPreview(this.revertTool);
      default:
        return assertNever(action);
    }
  }

  private createErrorResult(message: string): CallToolResult {
    return {
      content: [{ type: 'text', text: message }],
      isError: true,
    };
  }

  private resolveAction(action: unknown): CanonicalFileAction | undefined {
    if (typeof action !== 'string') {
      return undefined;
    }
    if (!action) {
      return undefined;
    }
    const allowed: CanonicalFileAction[] = [
      'transfer',
      'view',
      'write',
      'update',
      'delete',
      'image_analyze',
      'image_to_text',
      'search',
      'search_paths',
      'search_content',
      'open',
      'patch',
      'session_write',
      'revert',
    ];
    return allowed.includes(action as CanonicalFileAction)
      ? (action as CanonicalFileAction)
      : undefined;
  }

  private normalizeArgsForAction(
    action: CanonicalFileAction,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Record<string, any> {
    const normalized = { ...args };

    if (this.shouldDisableIdeOpening(context)) {
      normalized.open_in_ide = false;
    } else if (normalized.open_in_ide === undefined) {
      if (this.shouldOpenInIdeByDefaultForLocalMutation(action)) {
        normalized.open_in_ide = true;
      }
    }

    return normalized;
  }

  private shouldDisableIdeOpening(context?: ToolExecutionContext): boolean {
    return (
      context?.isRemoteSession === true ||
      process.env.AGLIT_DISABLE_REMOTE_IDE_OPENING === '1' ||
      process.env.AGLIT_MANAGED_DEVICE === '1' ||
      process.env.AGLIT_MANAGED_RUNTIME === '1' ||
      process.env.AGLIT_SUPERVISED_GENERATION === '1'
    );
  }

  private shouldOpenInIdeByDefaultForLocalMutation(action: CanonicalFileAction): boolean {
    return (
      action === 'write' ||
      action === 'update' ||
      action === 'patch' ||
      action === 'revert' ||
      action === 'open'
    );
  }
}
