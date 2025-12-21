import { CallToolResult, getToolSchema, ExtendedJSONSchema } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import type { FileToolInterface } from '../file-provider';

// Import existing tool implementations to delegate to
import { ImageAnalysisTool } from './file-image-analysis-tool';
import { FileAnnotateTool } from './file-annotate-tool';
import { FileDeleteTool } from './file-delete';
import { FileSearchTool } from './file-search-tool';
import { FileUpdateTool } from './file-update-tool';
import { FileWriteTool } from './file-write-tool';
import { ViewFileTool } from './view-file';

/**
 * Consolidated file tool that routes actions to existing implementations.
 * Actions: view, write, update, delete, image_analyze, annotate, search
 */
export class FileTool implements FileToolInterface {
  // Delegate tools
  private viewTool = new ViewFileTool();
  private writeTool = new FileWriteTool();
  private updateTool = new FileUpdateTool();
  private deleteTool = new FileDeleteTool();
  private imageAnalyzeTool = new ImageAnalysisTool();
  private annotateTool = new FileAnnotateTool();
  private searchTool = new FileSearchTool();

  get id(): string {
    return 'p1_file_session';
  }

  get name(): string {
    return 'p1_file_session';
  }

  get displayName(): string {
    return 'File';
  }

  get description(): string {
    return 'Unified file operations tool. Use action parameter for view, write, update, delete, image_analyze, annotate, or search.';
  }

  get inputSchema(): ExtendedJSONSchema {
    const schema = getToolSchema('p1_file_session')?.inputSchema;
    return schema ?? { type: 'object', properties: {}, required: [] };
  }

  get outputSchema(): ExtendedJSONSchema | undefined {
    return getToolSchema('p1_file_session')?.outputSchema ?? undefined;
  }

  get autoExecute(): string[] {
    return ['view', 'search'];
  }

  async execute(
    terminalService: TerminalService,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { action } = args;

    if (!action) {
      return this.createErrorResult('action is required');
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

        case 'annotate':
          return await this.annotateTool.execute(terminalService, args, context);

        case 'search':
          return await this.searchTool.execute(terminalService, args, context);

        default:
          return this.createErrorResult(
            `Invalid action: ${action}. Use view, write, update, delete, image_analyze, annotate, or search.`
          );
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
    const { action } = args;

    // Helper to get preview from a tool that may or may not implement getToolPreview
    const getPreview = (tool: any) =>
      typeof tool.getToolPreview === 'function'
        ? tool.getToolPreview(terminalService, args, sessionId)
        : null;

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
      case 'annotate':
        return getPreview(this.annotateTool);
      case 'search':
        return getPreview(this.searchTool);
      default:
        return null;
    }
  }

  private createErrorResult(message: string): CallToolResult {
    return {
      content: [{ type: 'text', text: message }],
      isError: true,
    };
  }
}
