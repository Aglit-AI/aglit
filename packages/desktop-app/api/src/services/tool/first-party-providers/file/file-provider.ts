import { CallToolResult } from '@aglit-ai/types';
import type { LiveStreamEvent, LiveStreamMedia } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { TerminalService } from '../../../core/terminal-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';

// Import file-specific tools
import { ImageAnalysisTool } from './tools/file-analysis-tool';
import { FileDeleteTool } from './tools/file-delete';
import { FileUpdateTool } from './tools/file-update-tool';
import { FileWriteTool } from './tools/file-write-tool';
import { ViewFileTool } from './tools/view-file';

export interface FileTool {
  id: string;
  name: string;
  displayName?: string;
  description: string;
  shortDescription?: string;
  categories?: string[];
  providerId: string;
  autoExecute?: boolean;
  inputSchema: Record<string, unknown>;
  execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult>;
}

/**
 * File Provider - Provides file operation tools with live stream integration
 * These tools handle file reading, writing, and updating with visual streaming
 */
@singleton()
export class FileProvider implements FirstPartyToolProvider {
  name = 'file';
  requiresAuth = false;
  private tools: Map<string, FileTool> = new Map();

  constructor(
    @inject('TerminalService') private terminalService: TerminalService,
    @inject(LiveStreamControllerService)
    private liveStreamControllerService: LiveStreamControllerService
  ) {
    // Register all file-specific tools
    this.registerTools([
      FileWriteTool,
      FileUpdateTool,
      ViewFileTool,
      FileDeleteTool,
      ImageAnalysisTool,
    ]);

    logger.log(`📁 [FileProvider] Initialized with ${this.tools.size} file operation tools`);
  }

  /**
   * Register file tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }

        // Create tool instance
        const tool = new ToolClass();

        // Validate that tool implements the FileTool interface properly
        if (
          !tool.id ||
          !tool.name ||
          !tool.description ||
          !tool.inputSchema ||
          typeof tool.execute !== 'function'
        ) {
          throw new Error(
            `Tool ${ToolClass.name} does not implement the required FileTool interface`
          );
        }

        this.tools.set(tool.id, tool);
        logger.log(`📁 [FileProvider] Registered tool:`, tool.id);
      } catch (error) {
        logger.error(
          `❌ [FileProvider] Failed to register tool ${ToolClass?.name}:`,
          error instanceof Error ? error.message : String(error)
        );
      }
    }
  }

  /**
   * Get all registered file tools
   */
  getTools(): ProviderTool[] {
    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);

      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName,
        description: tool.description,
        shortDescription:
          tool.shortDescription ||
          (tool.description.length > 100
            ? `${tool.description.substring(0, 97)}...`
            : tool.description),
        categories: tool.categories || ['Shell'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        autoExecute: tool.autoExecute,
        inputSchema: tool.inputSchema as any,
      };
    });
  }

  /**
   * Execute a file tool and manage its stream
   */
  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const tool = this.tools.get(toolName);
    if (!tool) {
      return {
        content: [
          {
            type: 'text',
            text: `Unknown file tool: ${toolName}`,
          },
        ],
        isError: true,
      };
    }

    logger.log(`📁 [FileProvider] Executing tool ${toolName} with args:`, args);

    try {
      // Execute the tool
      const result = await tool.execute(this.terminalService, args, context);

      // If the tool result includes stream metadata, initialize a file stream
      if (result._meta && context?.agentId && context?.sessionId) {
        const meta = result._meta as any;

        // Create file stream if we have file metadata
        if (meta.filePath && meta.assetEvent) {
          const streamId = this.generateFileStreamId(meta.filePath);

          // Publish file stream event
          const fileName = (meta.filePath as string).split('/').pop() || 'File';
          const now = Date.now();
          const media = meta.assetEvent.media as LiveStreamMedia | undefined;

          // Build file history entry for the UI (only for operations that modify files)
          const mediaMetadata =
            media && 'metadata' in media
              ? (media.metadata as Record<string, unknown> | undefined)
              : undefined;
          const operation = mediaMetadata?.operation as string | undefined;

          // Skip history entries for read-only operations (file_view doesn't change the file)
          const isReadOnlyOperation = operation === 'file_view';

          // Build frames array with FileFrame for file operations
          const statusMessage = mediaMetadata?.statusMessage as string | undefined;
          const snapshotText = media?.kind === 'text' ? (media.text ?? '') : '';
          const beforeSnapshot = mediaMetadata?.beforeSnapshot as string | undefined;
          const diffText = mediaMetadata?.diffText as string | undefined;

          // Map operation to FileFrame operation type
          const fileOperation = (operation ?? 'update') as
            | 'create'
            | 'update'
            | 'delete'
            | 'read'
            | 'replace'
            | 'insert'
            | 'append';

          const frames = [
            {
              type: 'file' as const,
              operation: fileOperation,
              summary:
                statusMessage ?? (operation ? `${operation.replace(/_/g, ' ')}` : 'File updated'),
              before: beforeSnapshot ?? null,
              after: snapshotText,
              diff: diffText ?? null,
              timestamp: now,
            },
          ];

          let enrichedMedia = media;
          if (!isReadOnlyOperation) {
            const eventId = mediaMetadata?.eventId as string | undefined;
            const snapshotFormat = media?.kind === 'text' ? (media.format ?? 'plain') : null;
            const diffFormat = mediaMetadata?.diffFormat as string | undefined;

            const fileHistoryEntry = {
              id: eventId ?? `${streamId}-${now}`,
              summary:
                statusMessage ?? (operation ? `${operation.replace(/_/g, ' ')}` : 'File updated'),
              operation: operation ?? null,
              updatedAt: now,
              snapshotText,
              snapshotFormat,
              beforeSnapshot: beforeSnapshot ?? null,
              diffText: diffText ?? null,
              diffFormat: diffFormat ?? null,
              metadata: {
                filePath: meta.filePath,
                ...(mediaMetadata ?? {}),
              },
            };

            // Add fileHistory to media metadata (for backwards compatibility)
            enrichedMedia = media
              ? {
                  ...media,
                  metadata: {
                    ...(mediaMetadata ?? {}),
                    fileHistory: [fileHistoryEntry],
                  },
                }
              : undefined;
          }

          const snapshot: LiveStreamEvent = {
            streamId,
            appId: 'file',
            appName: 'File',
            windowId: meta.filePath,
            windowName: fileName,
            media: enrichedMedia,
            frames,
            timestamp: now,
            updatedAt: now,
            status: meta.assetEvent.status || 'ended',
            metadata: {
              filePath: meta.filePath,
              action: meta.action,
            },
          };
          await this.liveStreamControllerService.publishEvent(
            context.agentId,
            context.sessionId,
            snapshot
          );

          // Persist the snapshot to state
          await this.liveStreamControllerService.persistStreamSnapshot({
            agentId: context.agentId,
            sessionId: context.sessionId,
            streamId,
            streamType: 'file',
            snapshot,
          });

          logger.log(`📁 [FileProvider] Created file stream ${streamId} for ${meta.filePath}`);
        }
      }

      return result;
    } catch (error: any) {
      logger.error(`❌ [FileProvider] Tool execution failed for ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `File operation failed: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          error: error?.message ?? String(error),
        },
      };
    }
  }

  /**
   * Generate a consistent stream ID for a file path
   * Sanitizes the ID to avoid issues with special characters (dots, etc.)
   */
  private generateFileStreamId(filePath: string): string {
    // Use a simple hash of the file path to create a consistent stream ID
    // This ensures the same file always gets the same stream ID
    const normalized = filePath.replace(/\\/g, '/');
    const filename = normalized.split('/').pop() || 'file';
    // Sanitize filename to replace dots and other special chars with underscores
    const sanitizedFilename = filename.replace(/[^a-zA-Z0-9_-]+/g, '_');
    return `file-${sanitizedFilename}-${this.simpleHash(normalized)}`;
  }

  /**
   * Simple hash function for generating consistent IDs
   */
  private simpleHash(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return Math.abs(hash).toString(36);
  }

  async setup(): Promise<any> {
    return {
      status: 'ready' as const,
      message: 'File provider is ready',
    };
  }

  async teardown(): Promise<void> {
    logger.log('📁 [FileProvider] Teardown called');
  }
}
