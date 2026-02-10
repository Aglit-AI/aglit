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
import { FileSearchTool } from './file-search-tool';
import { FileUpdateTool } from './file-update-tool';
import { FileWriteTool } from './file-write-tool';
import { SessionWriteTool } from './session-write-tool';
import { ViewFileTool } from './view-file';

type FileAction =
  | 'view'
  | 'write'
  | 'update'
  | 'delete'
  | 'image_analyze'
  | 'image_to_text'
  | 'annotate'
  | 'search'
  | 'open'
  | 'session_write';

const VISION_CAPABLE_PROVIDERS = new Set<Provider>(['codex', 'claude', 'gemini', 'qwen']);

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
  private sessionWriteTool = new SessionWriteTool();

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
    return 'Unified file operations tool. Use action parameter for view, write, update, delete, image_analyze, image_to_text, annotate, search, or open.';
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
    const action = args.action as FileAction | undefined;

    if (!action) {
      return this.createErrorResult('action is required');
    }

    const provider = context?.provider;
    // Root-agent + vision-capable providers should not use the legacy "image_analyze" path.
    // Instead, return a normal view response (which includes an inline image attachment for
    // Gemini/Claude/Qwen, or a session read path for Codex). Returning success here avoids
    // the common "retry loop" where the LLM keeps calling image_analyze after an error.
    if (action === 'image_analyze') {
      const providerSupportsVision = provider ? VISION_CAPABLE_PROVIDERS.has(provider) : false;
      const isRootAgent = context?.agentId === 'root-agent';
      if (isRootAgent || providerSupportsVision) {
        const viewArgs = { ...args, action: 'view' as const };
        const viewResult = await this.viewTool.execute(terminalService, viewArgs, context);
        const existingContent = Array.isArray(viewResult.content) ? viewResult.content : [];
        const guidance = isRootAgent
          ? 'image_analyze is disabled for root-agent. Returned a normal image view result instead.'
          : `This session is using ${provider}, which supports vision. Returned a normal image view result instead (do not call p1_file action="image_analyze").`;
        return {
          ...viewResult,
          // Preserve errors from view (e.g. file not found), but avoid throwing an error just
          // because the caller requested image_analyze.
          isError: viewResult.isError === true,
          content: [{ type: 'text', text: guidance }, ...existingContent],
        };
      }
    }

    const isCodexProvider = context?.provider === 'codex';
    const isMutatingAction =
      action === 'write' ||
      action === 'update' ||
      action === 'delete' ||
      action === 'session_write';
    if (isCodexProvider && isMutatingAction) {
      return this.createErrorResult(
        'File modifications are disabled for Codex sessions. Use read-only actions like view, search, or image analysis.'
      );
    }

    try {
      switch (action) {
        case 'view':
          return await this.viewTool.execute(terminalService, args, context);

        case 'write':
          return await this.writeTool.execute(terminalService, args, context);

        case 'update':
          return await this.updateTool.execute(terminalService, args, context);

        case 'delete':
          return await this.deleteTool.execute(terminalService, args, context);

        case 'image_analyze':
          return await this.imageAnalyzeTool.execute(terminalService, args, context);

        case 'image_to_text':
          return await this.imageToTextTool.execute(terminalService, args, context);

        case 'annotate':
          return await this.annotateTool.execute(terminalService, args, context);

        case 'search':
          return await this.searchTool.execute(terminalService, args, context);

        case 'open':
          return await this.openTool.execute(terminalService, args, context);

        case 'session_write':
          return await this.sessionWriteTool.execute(terminalService, args, context);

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
    const action = args.action as FileAction | undefined;

    // Helper to get preview from a tool that may or may not implement getToolPreview
    const getPreview = (tool: any) =>
      typeof tool.getToolPreview === 'function'
        ? tool.getToolPreview(terminalService, args, sessionId)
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
        return getPreview(this.searchTool);
      case 'open':
        return getPreview(this.openTool);
      case 'session_write':
        return getPreview(this.sessionWriteTool);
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
}
