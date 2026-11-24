import { container } from 'tsyringe';
import { EmployeeManagementService } from '../../../../agent/employee-management-service';
import { browseProjectDirectory, resolveProjectDirectory } from '../../../../chat/project-directory';
import { assertPathAllowedForRead, ensureTerminalSessionForFileOps } from '../file-tool-service';
import { resolveAglitWorkspaceRoot, resolveProviderWorkingDirectory } from '../../../../../utils/workspace-root';
import { CallToolResult, getToolSchema, ExtendedJSONSchema, Provider } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import type { FileToolInterface } from '../file-provider';

// Import existing tool implementations to delegate to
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
  | 'browse'
  | 'view'
  | 'write'
  | 'update'
  | 'delete'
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
  'x_aglit_ai_approval_request',
  'x_aglit_ai_tool_approval_image',
  'x_aglit_ai_set_chat_title',
]);

// Some models send the target path next to a patch although the patch headers carry it.
// Accept that redundant hint only when it names a file the patch already targets.
const PATCH_PATH_HINTS = ['file_path', 'path'] as const;
const PATCH_HEADER_PATHS = /^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/gm;

const normalizePatchPathHint = (value: string): string =>
  value.trim().replace(/^['"]|['"]$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');

function stripPatchPathHints(args: Record<string, any>): { args: Record<string, any>; error?: string } {
  const hints = PATCH_PATH_HINTS.filter(key => key in args);
  if (!hints.length) return { args };
  const targets = typeof args.patch === 'string'
    ? [...args.patch.matchAll(PATCH_HEADER_PATHS)].map(match => normalizePatchPathHint(match[1]))
    : [];
  const rest = { ...args };
  for (const key of hints) {
    const value = rest[key];
    delete rest[key];
    if (typeof value !== 'string' || !value.trim()) {
      return { args, error: `${key} must be a non-empty string when given with action="patch".` };
    }
    const hint = normalizePatchPathHint(value);
    if (!targets.some(target => target === hint || target.endsWith(`/${hint}`) || hint.endsWith(`/${target}`))) {
      return {
        args,
        error: `${key} "${value}" is not a file targeted by the patch headers. Name every file in the patch's "*** Add/Update/Delete File:" headers; ${key} is optional for action="patch".`,
      };
    }
  }
  return { args: rest };
}

const ACTION_ARGUMENTS: Record<CanonicalFileAction, ReadonlySet<string>> = {
  browse: new Set(['action', 'path']),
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
 */
export class FileTool implements FileToolInterface {
  // Delegate tools
  private viewTool = new ViewFileTool();
  private writeTool = new FileWriteTool();
  private updateTool = new FileUpdateTool();
  private deleteTool = new FileDeleteTool();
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
    return (
      getToolSchema('p1_file')?.description ?? 'File operations using the declared action schema.'
    );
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

    if (action === 'patch') {
      const stripped = stripPatchPathHints(args);
      if (stripped.error) return this.createErrorResult(stripped.error);
      args = stripped.args;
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
        case 'browse': {
          if (!context?.employeeId) throw new Error('An authenticated agent context is required.');
          const agent = await container.resolve(EmployeeManagementService).getAgent(context.employeeId, { skipProviderHydration: true });
          if (!agent) throw new Error('Agent unavailable');
          const { windowId } = await ensureTerminalSessionForFileOps(terminalService, context);
          const target = await resolveProjectDirectory(args.path ?? agent.startDirectory ?? resolveAglitWorkspaceRoot() ?? resolveProviderWorkingDirectory());
          assertPathAllowedForRead(terminalService, windowId, target);
          const directory = await browseProjectDirectory(target);
          const result = { action: 'browse' as const, ...directory };
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result, _meta: { result }, isError: false };
        }
        
        case 'view':
          return await this.viewTool.execute(terminalService, normalizedArgs, context);

        case 'write':
          return await this.writeTool.execute(terminalService, normalizedArgs, context);

        case 'update':
          return await this.updateTool.execute(terminalService, normalizedArgs, context);

        case 'delete':
          return await this.deleteTool.execute(terminalService, normalizedArgs, context);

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
    if (action === 'patch') {
      const stripped = stripPatchPathHints(args);
      if (stripped.error) return null;
      args = stripped.args;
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
      case 'browse': return { action, path: args.path };
      
      case 'view':
        return getPreview(this.viewTool);
      case 'write':
        return getPreview(this.writeTool);
      case 'update':
        return getPreview(this.updateTool);
      case 'delete':
        return getPreview(this.deleteTool);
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
      'browse',
      'view',
      'write',
      'update',
      'delete',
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

    if (action === 'search_paths' || action === 'search_content') {
      // Framework metadata has already passed the outer audit/approval boundary.
      // Keep the original args/context intact; delegate only search-domain inputs.
      for (const key of INTERNAL_ARGUMENTS) delete normalized[key];
    }

    if (!ACTION_ARGUMENTS[action].has('open_in_ide')) return normalized;

    if (this.shouldDisableIdeOpening(context)) {
      normalized.open_in_ide = false;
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
}
