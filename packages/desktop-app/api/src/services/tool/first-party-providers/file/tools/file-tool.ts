import { CallToolResult, getToolSchema, ExtendedJSONSchema, Provider } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import type { FileToolInterface } from '../file-provider';

// Import existing tool implementations to delegate to
import { ImageAnalysisTool } from './file-image-analysis-tool';
import { ImageToTextTool } from './file-image-to-text-tool';
import { FileAnnotateTool } from './file-annotate-tool';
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
  | 'view'
  | 'write'
  | 'update'
  | 'delete'
  | 'image_analyze'
  | 'image_to_text'
  | 'annotate'
  | 'search'
  | 'search_paths'
  | 'search_content'
  | 'open'
  | 'patch'
  | 'session_write'
  | 'revert';

type FileAction = CanonicalFileAction | 'read' | 'edit';

function assertNever(x: never): never {
  throw new Error(`Unexpected file action: ${x}`);
}

/**
 * Consolidated file tool that routes actions to existing implementations.
 * Actions: view, write, update, delete, image_analyze, image_to_text, annotate, search
 */
export class FileTool implements FileToolInterface {
  // Delegate tools
  private viewTool = new ViewFileTool();
  private writeTool = new FileWriteTool();
  private updateTool = new FileUpdateTool();
  private deleteTool = new FileDeleteTool();
  private imageAnalyzeTool = new ImageAnalysisTool();
  private imageToTextTool = new ImageToTextTool();
  private annotateTool = new FileAnnotateTool();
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
    return 'Unified file operations tool. Use action parameter for view, write, update, patch, revert, delete, image_analyze, image_to_text, annotate, search, search_paths, search_content, open, or session_write.';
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
    const action = this.resolveAction(args.action);

    if (!action) {
      if (typeof args?.action === 'string' && args.action.trim()) {
        return this.createErrorResult(`unsupported action: ${args.action}`);
      }
      return this.createErrorResult('action is required');
    }

    const normalizedArgs = this.normalizeArgsForAction(action, args, context);

    try {
      switch (action) {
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

        case 'annotate':
          return await this.annotateTool.execute(terminalService, normalizedArgs, context);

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
    const normalizedArgs = action ? this.normalizeArgsForAction(action, args) : args;

    // Helper to get preview from a tool that may or may not implement getToolPreview
    const getPreview = (tool: any) =>
      typeof tool.getToolPreview === 'function'
        ? tool.getToolPreview(terminalService, normalizedArgs, sessionId)
        : null;

    if (!action) {
      return null;
    }

    // Delegate to the appropriate tool's preview if available
    switch (action) {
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
      case 'annotate':
        return getPreview(this.annotateTool);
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
    const normalized = action.trim().toLowerCase();
    if (!normalized) {
      return undefined;
    }
    if (normalized === 'read') {
      return 'view';
    }
    if (normalized === 'edit') {
      return 'update';
    }
    const allowed: CanonicalFileAction[] = [
      'view',
      'write',
      'update',
      'delete',
      'image_analyze',
      'image_to_text',
      'annotate',
      'search',
      'search_paths',
      'search_content',
      'open',
      'patch',
      'session_write',
      'revert',
    ];
    return allowed.includes(normalized as CanonicalFileAction)
      ? (normalized as CanonicalFileAction)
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

    if (typeof normalized.path === 'string' && typeof normalized.file_path !== 'string') {
      normalized.file_path = normalized.path;
    }

    if (typeof normalized.terminalId === 'string' && typeof normalized.windowId !== 'string') {
      normalized.windowId = normalized.terminalId;
    }

    if (action === 'update') {
      if (typeof normalized.oldString === 'string' && typeof normalized.old_string !== 'string') {
        normalized.old_string = normalized.oldString;
      }
      if (typeof normalized.new_string === 'string' && typeof normalized.content !== 'string') {
        normalized.content = normalized.new_string;
      }
      if (typeof normalized.newString === 'string' && typeof normalized.new_string !== 'string') {
        normalized.new_string = normalized.newString;
      }
      if (typeof normalized.newString === 'string' && typeof normalized.content !== 'string') {
        normalized.content = normalized.newString;
      }
      if (
        typeof normalized.replaceAll === 'boolean' &&
        typeof normalized.replace_all !== 'boolean'
      ) {
        normalized.replace_all = normalized.replaceAll;
      }
      if (
        typeof normalized.expectedReplacements === 'number' &&
        typeof normalized.expected_replacements !== 'number'
      ) {
        normalized.expected_replacements = normalized.expectedReplacements;
      }
    }

    if (action === 'search_paths') {
      if (
        typeof normalized.pattern === 'string' &&
        normalized.pattern.trim().length > 0 &&
        typeof normalized.file_pattern !== 'string'
      ) {
        normalized.file_pattern = normalized.pattern;
      }
    }

    if (action === 'search_content') {
      if (
        typeof normalized.query === 'string' &&
        normalized.query.trim().length > 0 &&
        typeof normalized.pattern !== 'string'
      ) {
        normalized.pattern = normalized.query;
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
      process.env.AGLIT_SUPERVISED_GENERATION === '1' ||
      Boolean(process.env.AGLIT_DEPLOY_GENERATION_ID?.trim())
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
