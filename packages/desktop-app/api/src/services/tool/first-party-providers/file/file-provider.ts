import type { FileFrame, LiveStream, ToolAnnotation, VisualFrame } from '@aglit-ai/types';
import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { TerminalService } from '../../../core/terminal/terminal-automation-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { sanitizeFileStreamText } from './file-tool-service';

// Import consolidated file tool
import { FileTool } from './tools/file-tool';

export interface FileToolInterface {
  id: string;
  name: string;
  displayName?: string;
  description?: string;
  shortDescription?: string;
  categories?: string[];
  providerId?: string;
  isReadOnly?: boolean | string[];
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult>;
  /** Optional method to compute preview metadata before execution */
  getToolPreview?(
    terminalService: TerminalService,
    args: any,
    sessionId?: string
  ): Record<string, any> | null;
}

/**
 * File Provider - Provides file operation tools with live stream integration
 * These tools handle file reading, writing, and updating with visual streaming
 */
@singleton()
export class FileProvider implements FirstPartyToolProvider {
  name = 'file';
  requiresAuth = false;
  private tools: Map<string, FileToolInterface> = new Map();

  constructor(
    @inject('TerminalService') private terminalService: TerminalService,
    @inject(LiveStreamControllerService)
    private liveStreamControllerService: LiveStreamControllerService
  ) {
    // Register consolidated file tool (delegates to individual implementations)
    this.registerTools([FileTool]);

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
        if (!tool.id || !tool.name || typeof tool.execute !== 'function') {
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
      const spec = getToolSchema(tool.id);
      const description = spec?.description || tool.description || '';
      const shortDescription =
        description
          .split(/\r?\n/g)
          .map(line => line.trim())
          .filter(Boolean)[0] || '';

      return {
        id: tool.id,
        name: tool.name,
        displayName: spec?.displayName || tool.displayName,
        description,
        shortDescription,
        categories: tool.categories || ['Shell'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        isReadOnly: spec?.isReadOnly,
        inputSchema: (spec?.inputSchema ?? tool.inputSchema) as any,
        outputSchema: (spec?.outputSchema ?? tool.outputSchema) as any,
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

        logger.log(`📁 [FileProvider] Tool result _meta:`, {
          hasFilePath: !!meta.filePath,
          hasAssetEvent: !!meta.assetEvent,
          filePath: meta.filePath,
        });

        const assetEntries = Array.isArray(meta.assetEvents)
          ? meta.assetEvents.filter(
              (entry: unknown) =>
                entry &&
                typeof entry === 'object' &&
                typeof (entry as Record<string, unknown>).filePath === 'string' &&
                (entry as Record<string, unknown>).assetEvent &&
                typeof (entry as Record<string, unknown>).assetEvent === 'object'
            )
          : meta.filePath && meta.assetEvent
            ? [{ filePath: meta.filePath, assetEvent: meta.assetEvent }]
            : [];

        for (let index = 0; index < assetEntries.length; index += 1) {
          const assetEntry = assetEntries[index] as {
            filePath: string;
            assetEvent: Record<string, unknown>;
          };
          const assetMetadata =
            assetEntry.assetEvent.metadata && typeof assetEntry.assetEvent.metadata === 'object'
              ? (assetEntry.assetEvent.metadata as Record<string, unknown>)
              : {};
          if (assetMetadata.suppressLiveStreamRender === true) {
            logger.log(`📁 [FileProvider] Suppressing file live stream render:`, {
              filePath: assetEntry.filePath,
              action: meta.action,
            });
            continue;
          }
          if (
            this.isTerminalArtifactRead({
              baseMeta: meta,
              filePath: assetEntry.filePath,
              assetEvent: assetEntry.assetEvent,
            })
          ) {
            logger.log(`📁 [FileProvider] Skipping file stream for terminal artifact read:`, {
              filePath: assetEntry.filePath,
              action: meta.action,
            });
            continue;
          }
          const streamId = await this.publishFileAssetEvent({
            baseMeta: meta,
            filePath: assetEntry.filePath,
            assetEvent: assetEntry.assetEvent,
            context,
          });
          if (index === 0) {
            (result._meta as any).windowId = streamId;
          }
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

  private mapFileOperation(
    operation: string | undefined,
    metadata: Record<string, unknown> | undefined
  ): FileFrame['operation'] {
    if (!operation) {
      return 'update';
    }

    if (
      operation === 'create' ||
      operation === 'update' ||
      operation === 'delete' ||
      operation === 'read' ||
      operation === 'replace' ||
      operation === 'insert' ||
      operation === 'append' ||
      operation === 'revert'
    ) {
      return operation;
    }

    if (operation === 'file_write' || operation === 'session_write') {
      return metadata?.existedBefore === true ? 'update' : 'create';
    }
    if (operation === 'file_update') {
      const mode = typeof metadata?.mode === 'string' ? metadata.mode : '';
      if (mode === 'insert_after') return 'insert';
      if (mode === 'delete') return 'delete';
      return 'replace';
    }
    if (operation === 'file_delete') {
      return 'delete';
    }
    if (operation === 'file_view') {
      return 'read';
    }
    if (operation === 'file_revert') {
      return 'revert';
    }
    if (operation === 'file_patch') {
      const patchOperation =
        typeof metadata?.patchOperation === 'string' ? metadata.patchOperation : '';
      if (patchOperation === 'add') return 'create';
      if (patchOperation === 'delete') return 'delete';
      if (patchOperation === 'update') return 'replace';
      if (patchOperation === 'move') return 'update';
      return 'update';
    }

    return 'update';
  }
  private isTerminalArtifactRead(params: {
    baseMeta: Record<string, unknown>;
    filePath: string;
    assetEvent: Record<string, unknown>;
  }): boolean {
    const { baseMeta, filePath, assetEvent } = params;
    const assetMetadata =
      assetEvent.metadata && typeof assetEvent.metadata === 'object'
        ? (assetEvent.metadata as Record<string, unknown>)
        : {};

    const operationCandidates = [assetMetadata.operation, baseMeta.action, baseMeta.operation];
    const isFileView = operationCandidates.some(candidate => {
      if (typeof candidate !== 'string') {
        return false;
      }
      const normalized = candidate.trim().toLowerCase();
      return normalized === 'file_view' || normalized === 'view';
    });
    if (!isFileView) {
      return false;
    }

    const terminalPathHints = ['/terminal-assets/', '/terminals/', '.ansi'];
    const candidatePaths = [
      filePath,
      typeof assetMetadata.filePath === 'string' ? assetMetadata.filePath : undefined,
      typeof assetMetadata.sessionReadPath === 'string' ? assetMetadata.sessionReadPath : undefined,
      typeof assetMetadata.sharedPath === 'string' ? assetMetadata.sharedPath : undefined,
      typeof baseMeta.filePath === 'string' ? baseMeta.filePath : undefined,
      typeof baseMeta.sessionReadPath === 'string' ? baseMeta.sessionReadPath : undefined,
      typeof baseMeta.sharedPath === 'string' ? baseMeta.sharedPath : undefined,
    ]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map(value => value.replace(/\\/g, '/').toLowerCase());

    return candidatePaths.some(candidate =>
      terminalPathHints.some(hint => candidate.includes(hint))
    );
  }

  private async publishFileAssetEvent(params: {
    baseMeta: Record<string, unknown>;
    filePath: string;
    assetEvent: Record<string, unknown>;
    context: ToolExecutionContext;
  }): Promise<string> {
    const { baseMeta, filePath, assetEvent, context } = params;
    const streamId = this.generateFileStreamId(filePath);
    logger.log(`📁 [FileProvider] Creating/updating file stream:`, {
      streamId,
      filePath,
      agentId: context.agentId,
      sessionId: context.sessionId,
    });

    const fileName = filePath.replace(/\\/g, '/').split('/').pop() || 'File';
    const now = Date.now();

    const pickNonEmptyString = (value: unknown): string | undefined => {
      if (typeof value !== 'string') {
        return undefined;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };

    const rawAssetMetadata = assetEvent.metadata as Record<string, unknown> | undefined;
    const mergedAssetMetadata: Record<string, unknown> = {
      ...(rawAssetMetadata ?? {}),
    };
    const topLevelSessionReadPath = pickNonEmptyString(baseMeta.sessionReadPath);
    const topLevelSharedPath = pickNonEmptyString(baseMeta.sharedPath);
    const topLevelSessionReadLinkType = pickNonEmptyString(baseMeta.sessionReadLinkType);
    const topLevelFilePath = pickNonEmptyString(filePath);
    if (topLevelSessionReadPath && !pickNonEmptyString(mergedAssetMetadata.sessionReadPath)) {
      mergedAssetMetadata.sessionReadPath = topLevelSessionReadPath;
    }
    if (topLevelSharedPath && !pickNonEmptyString(mergedAssetMetadata.sharedPath)) {
      mergedAssetMetadata.sharedPath = topLevelSharedPath;
    }
    if (
      topLevelSessionReadLinkType &&
      !pickNonEmptyString(mergedAssetMetadata.sessionReadLinkType)
    ) {
      mergedAssetMetadata.sessionReadLinkType = topLevelSessionReadLinkType;
    }
    if (topLevelFilePath && !pickNonEmptyString(mergedAssetMetadata.filePath)) {
      mergedAssetMetadata.filePath = topLevelFilePath;
    }

    const operation = mergedAssetMetadata.operation as string | undefined;
    const statusMessage = mergedAssetMetadata.statusMessage as string | undefined;
    const rawSnapshotText = (mergedAssetMetadata.snapshotText as string) ?? '';
    const snapshotText = sanitizeFileStreamText({
      filePath,
      content: rawSnapshotText,
      metadata: mergedAssetMetadata,
    });
    const beforeSnapshotRaw = mergedAssetMetadata.beforeSnapshot as string | undefined;
    const beforeSnapshot =
      typeof beforeSnapshotRaw === 'string'
        ? sanitizeFileStreamText({
            filePath,
            content: beforeSnapshotRaw,
            metadata: mergedAssetMetadata,
          })
        : undefined;
    const diffTextRaw = mergedAssetMetadata.diffText as string | undefined;
    const diffText =
      typeof diffTextRaw === 'string'
        ? sanitizeFileStreamText({
            filePath,
            content: diffTextRaw,
            metadata: mergedAssetMetadata,
            maxChars: 200_000,
          })
        : undefined;
    const sanitizedAssetMetadata: Record<string, unknown> = {
      ...mergedAssetMetadata,
      snapshotText,
      beforeSnapshot: beforeSnapshot ?? null,
      diffText: diffText ?? null,
    };
    const isImage = mergedAssetMetadata.isImage as boolean | undefined;
    const imagePath = mergedAssetMetadata.imagePath as string | undefined;
    const preferredPreviewPath =
      pickNonEmptyString(sanitizedAssetMetadata.sessionReadPath) ??
      pickNonEmptyString(sanitizedAssetMetadata.sharedPath) ??
      filePath;

    let frames: Array<VisualFrame | FileFrame>;
    if (isImage && imagePath) {
      frames = [
        {
          type: 'visual',
          path: imagePath,
          timestamp: now,
        },
      ];
    } else {
      const fileOperation = this.mapFileOperation(operation, sanitizedAssetMetadata);
      frames = [
        {
          type: 'file',
          operation: fileOperation,
          summary: statusMessage ?? this.getDefaultOperationSummary(fileOperation),
          before: beforeSnapshot ?? null,
          after: snapshotText,
          diff: diffText ?? null,
          metadata: sanitizedAssetMetadata,
          timestamp: now,
        },
      ];
    }

    const toolReason =
      statusMessage ||
      (operation
        ? `${operation.charAt(0).toUpperCase()}${operation.slice(1).replace(/_/g, ' ')}`
        : 'File operation');
    const annotation: ToolAnnotation = {
      timestamp: now,
      toolReason,
      action: operation || 'file',
      toolId: context.toolId,
    };

    const snapshot: LiveStream = {
      streamId,
      sessionId: context.sessionId!,
      agentId: context.agentId!,
      appId: 'file',
      appName: 'File',
      windowId: preferredPreviewPath,
      windowName: fileName,
      frames,
      annotations: [annotation],
      timestamp: now,
      updatedAt: now,
      status: (assetEvent.status as LiveStream['status']) || 'ended',
    };
    await this.liveStreamControllerService.publishEvent(
      context.agentId,
      context.sessionId,
      snapshot
    );
    await this.liveStreamControllerService.persistStreamSnapshot({
      agentId: context.agentId,
      sessionId: context.sessionId,
      streamId,
      streamType: 'file',
      snapshot,
    });

    logger.log(`📁 [FileProvider] Created file stream ${streamId} for ${filePath}`);
    return streamId;
  }

  private getDefaultOperationSummary(operation: FileFrame['operation']): string {
    switch (operation) {
      case 'create':
        return 'Created file';
      case 'update':
        return 'Updated file';
      case 'delete':
        return 'Deleted file';
      case 'read':
        return 'Read file';
      case 'replace':
        return 'Replaced file content';
      case 'insert':
        return 'Inserted file content';
      case 'append':
        return 'Appended file content';
      case 'revert':
        return 'Reverted file';
      default:
        return 'File updated';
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

  /**
   * Get preview metadata for a tool before execution
   */
  getToolPreview(
    toolName: string,
    args: Record<string, any>,
    sessionId?: string
  ): Record<string, any> | null {
    const tool = this.tools.get(toolName);
    if (!tool?.getToolPreview) {
      return null;
    }
    return tool.getToolPreview(this.terminalService, args, sessionId);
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
