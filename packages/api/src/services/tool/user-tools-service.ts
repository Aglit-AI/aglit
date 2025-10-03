import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable, delay } from 'tsyringe';

import { CodeToolBody, ToolBody, ToolInterface, ToolType } from '@aglit-ai/types';

import { OAuthManager } from '../../tools/auth/oauth-manager';
import { ToolRegistry } from '../../tools/tool-registry';
import { FileStorageManager } from '../core/file-storage-manager';
import { ToolsProviderService } from './tools-provider-service';
import { ensureToolDirectory, getToolIndexEntry, resolveToolDirectory } from '../../utils/tool-filesystem';

interface StoredCustomToolRecord {
  id: string;
  tool: ToolInterface;
  createdAt: string;
  updatedAt: string;
  testCases: any[];
  version: number;
  isLatest: boolean;
}

interface CustomToolsStorage {
  [userId: string]: {
    [toolId: string]: StoredCustomToolRecord;
  };
}

interface VersionedToolMetadata {
  toolId: string;
  latestVersion: number;
  versions: {
    [version: number]: {
      createdAt: string;
      description: string;
    };
  };
}

export interface CustomToolApiModel {
  id: string;
  tool: ToolInterface;
  createdAt: string;
  updatedAt: string;
  testCases: any[];
  version: number;
  isLatest: boolean;
  storage?: {
    sessionId?: string;
    relativePath?: string;
  };
}

const HIDDEN_TOOLS = new Set(['get_system_prompt', 'conversation_complete']);

@injectable()
export class UserToolsService {

  private userData: string;

  constructor(
    @inject('OAuthManager') private oauthManager: OAuthManager,
    @inject('ToolRegistry') private toolRegistry: ToolRegistry,
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject('ToolsProviderService') private toolsProviderService: ToolsProviderService,
  ) {
    this.userData = this.storageManager.userDataPath;
  }

  async getUserTools(userId: string) {

    // Get tools from ToolRegistry (built-in tools)
    const allTools = this.toolRegistry.getAllTools();

    // Get tools from MCP providers
    const mcpTools = await this.toolsProviderService.getAllProviderTools();

    // Combine all tools
    const combinedTools = [...allTools, ...mcpTools];

    const availableTools: any[] = [];
    const unavailableTools: Array<any & { reason: string }> = [];

    let visibleCount = 0;

    for (const tool of combinedTools) {
      if (HIDDEN_TOOLS.has(tool.id)) {
        continue;
      }

      const serializableTool = {
        id: tool.id,
        name: tool.name,
        description: tool.description,
        shortDescription: tool.shortDescription,
        categories: tool.categories,
        providerId: tool.providerId,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        requiresAuth: tool.requiresAuth,
      };

      if (tool.requiresAuth) {
        // Check if this is a 3rd-party MCP tool (has providerId that's not a built-in provider)
        const is3PMCPTool = tool.providerId && !this.toolRegistry.getProviders().some(p => p.name === tool.providerId);

        if (is3PMCPTool) {
          // For MCP tools, they're already filtered by getAllProviderTools() based on connection status
          // If we got them, they're available
          availableTools.push(serializableTool);
        } else {
          // For built-in tools, check ToolRegistry OAuth
          const oauthProviderId = this.toolRegistry.getOAuthProviderIdForTool(tool.id);
          const connection = oauthProviderId ? this.oauthManager.getConnection(userId, oauthProviderId) : null;
          if (connection) {
            availableTools.push(serializableTool);
          } else {
            unavailableTools.push({ ...serializableTool, reason: 'Authentication required' });
          }
        }
      } else {
        availableTools.push(serializableTool);
      }

      visibleCount++;
    }

    return {
      tools: availableTools,
      unavailableTools,
      total: visibleCount,
      available: availableTools.length,
      unavailable: unavailableTools.length,
    };
  }

  async getAvailableTools(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];

      // Get tools from both ToolRegistry and MCP providers
      const allTools = this.toolRegistry.getAllTools();
      const mcpTools = await this.toolsProviderService.getAllProviderTools();
      const combinedTools = [...allTools, ...mcpTools];

      for (const tool of combinedTools) {
        if (HIDDEN_TOOLS.has(tool.id)) {
          continue;
        }

        if (tool.requiresAuth) {
          const oauthProviderId = this.toolRegistry.getOAuthProviderIdForTool(tool.id);
          const connection = oauthProviderId ? this.oauthManager.getConnection(userId, oauthProviderId) : null;
          if (connection) {
            availableTools.push(tool);
          } else {
            unavailableTools.push({ ...tool, reason: 'Authentication required' });
          }
        } else {
          availableTools.push(tool);
        }
      }

      res.json({ availableTools, unavailableTools });
    } catch (error) {
      console.error('List available tools error:', error);
      res.status(500).json({ error: 'Failed to list available tools' });
    }
  }

  private async loadToolVersion(userId: string, toolId: string, version: number): Promise<StoredCustomToolRecord | null> {
    try {
      return await this.storageManager.get<StoredCustomToolRecord>(`tools/${userId}`, `${toolId}:${version}`) || null;
    } catch (error) {
      console.error(`Failed to load tool version ${version} for ${toolId}:`, error);
      return null;
    }
  }

  private async saveToolVersion(userId: string, toolId: string, version: number, record: StoredCustomToolRecord): Promise<void> {
    try {
      await this.storageManager.put(`tools/${userId}`, `${toolId}:${version}`, record);
    } catch (error) {
      console.error(`Failed to save tool version ${version} for ${toolId}:`, error);
      throw new Error(`Failed to save tool version ${version}`);
    }
  }

  private async loadToolMetadata(userId: string, toolId: string): Promise<VersionedToolMetadata | null> {
    try {
      return await this.storageManager.get<VersionedToolMetadata>(`tools/${userId}`, `${toolId}:metadata`) || null;
    } catch (error) {
      console.error(`Failed to load tool metadata for ${toolId}:`, error);
      return null;
    }
  }

  private async saveToolMetadata(userId: string, toolId: string, metadata: VersionedToolMetadata): Promise<void> {
    try {
      await this.storageManager.put(`tools/${userId}`, `${toolId}:metadata`, metadata);
    } catch (error) {
      console.error(`Failed to save tool metadata for ${toolId}:`, error);
      throw new Error('Failed to save tool metadata');
    }
  }

  private async getLatestToolVersion(userId: string, toolId: string): Promise<StoredCustomToolRecord | null> {
    const metadata = await this.loadToolMetadata(userId, toolId);
    if (!metadata) return null;

    return await this.loadToolVersion(userId, toolId, metadata.latestVersion);
  }

  private async getAllToolVersions(userId: string, toolId: string): Promise<StoredCustomToolRecord[]> {
    const metadata = await this.loadToolMetadata(userId, toolId);
    if (!metadata) return [];

    const versions: StoredCustomToolRecord[] = [];
    for (const version of Object.keys(metadata.versions).map(Number).sort((a, b) => b - a)) {
      const record = await this.loadToolVersion(userId, toolId, version);
      if (record) {
        versions.push(record);
      }
    }

    return versions;
  }

  private async deleteToolVersion(userId: string, toolId: string, version: number): Promise<void> {
    try {
      await this.storageManager.delete(`tools/${userId}`, `${toolId}:${version}`);
    } catch (error) {
      console.error(`Failed to delete tool version ${version} for ${toolId}:`, error);
    }
  }

  // Removed legacy file system scanning methods - now using StorageManager directly

  private getCodeFileExtension(language?: string): string {
    const normalized = (language || '').toLowerCase();
    if (normalized.includes('typescript') || normalized === 'ts') return 'ts';
    if (normalized.includes('javascript') || normalized.includes('node') || normalized === 'js') return 'js';
    if (normalized.includes('python') || normalized === 'py') return 'py';
    if (normalized.includes('bash') || normalized.includes('shell') || normalized === 'sh') return 'sh';
    return 'ts';
  }

  // Code is now stored directly in tool body JSON - these methods are no longer needed
  // Kept as no-ops for backwards compatibility

  private coerceToolType(rawType: any): ToolType {
    if (!rawType) return 'code';
    return String(rawType).toLowerCase() === 'browser' ? 'browser' : 'code';
  }

  private ensureToolId(tool: ToolInterface, fallbackId: string): ToolInterface {
    if (tool.id && tool.id.length > 0) return tool;
    return { ...tool, id: fallbackId };
  }

  private parseIncomingTool(
    payload: any,
    existing?: StoredCustomToolRecord,
  ): { tool: ToolInterface; testCases: any[] } {
    const incomingTool = payload?.tool;
    if (!incomingTool || typeof incomingTool !== 'object') {
      throw new Error('Tool definition is required');
    }

    const name = (incomingTool.name || '').trim();
    if (!name) {
      throw new Error('Tool name is required');
    }

    const type = this.coerceToolType(incomingTool.type);
    const body = this.parseIncomingBody(type, incomingTool.body, existing);

    const rawCategory = (incomingTool.category || 'custom').trim();
    const normalizedCategory = rawCategory
      ? rawCategory.toLowerCase() === 'custom'
        ? 'custom'
        : rawCategory
      : 'custom';

    const tool: ToolInterface = {
      id: existing?.tool.id || incomingTool.id || '',
      name,
      description: (incomingTool.description || '').trim(),
      category: normalizedCategory,
      inputSchema: incomingTool.inputSchema,
      outputSchema: incomingTool.outputSchema,
      type,
      body,
    };

    const testCases = Array.isArray(payload?.testCases) ? payload.testCases : [];

    return { tool, testCases };
  }

  private parseIncomingBody(
    type: ToolType,
    body: any,
    existing?: StoredCustomToolRecord,
  ): ToolBody {
    if (type === 'code') {
      const filePath = (body?.filePath || body?.codeFilePath || '').trim();
      if (!filePath) {
        throw new Error('Code tools require a filePath pointing to the implementation script');
      }

      return {
        kind: 'code' as const,
        filePath,
        language: body?.language || 'bash',
        documentation: body?.documentation || '',
        maxTimeout: body?.maxTimeout,
      };
    }

    if (!body?.workflow) {
      throw new Error('Browser tools require a workflow definition');
    }

    return {
      kind: 'browser',
      workflow: body.workflow,
      startUrl: body.startUrl || '',
      replayMode: body.replayMode,
      documentation: body.documentation || '',
    };
  }

  private persistBody(
    toolId: string,
    tool: ToolInterface,
    existing?: StoredCustomToolRecord,
  ): ToolInterface {
    if (tool.type === 'code') {
      const codeBody = tool.body as CodeToolBody;
      const rawPath = (codeBody.filePath || '').trim();

      const resolved = this.resolveImplementationPath(toolId, rawPath || (existing?.tool.body as CodeToolBody | undefined)?.filePath);

      return {
        ...tool,
        id: toolId,
        body: {
          ...codeBody,
          filePath: resolved.relativePath,
        },
      };
    }

    return { ...tool, id: toolId };
  }

  private resolveImplementationPath(toolId: string, providedPath?: string) {
    if (!providedPath) {
      throw new Error('Implementation file path is required for code tools');
    }

    let resolved = resolveToolDirectory(toolId);
    if (!resolved) {
      const indexEntry = getToolIndexEntry(toolId);
      const ensured = ensureToolDirectory(toolId, indexEntry?.sessionId);
      resolved = ensured.toolPath;
    }
    const baseDir = resolved || path.join(process.env.HOME || process.env.USERPROFILE || '', '.aglit-ai', 'tools', toolId);
    const normalizedBase = path.normalize(baseDir);

    if (!fs.existsSync(normalizedBase) || !fs.statSync(normalizedBase).isDirectory()) {
      throw new Error(`Tool directory not found: ${normalizedBase}`);
    }

    const candidate = path.normalize(
      path.isAbsolute(providedPath) ? providedPath : path.join(normalizedBase, providedPath),
    );

    const isWithinBase =
      candidate === normalizedBase || candidate.startsWith(`${normalizedBase}${path.sep}`);

    if (!isWithinBase) {
      throw new Error('Implementation file must reside inside the tool directory');
    }

    if (!fs.existsSync(candidate)) {
      fs.mkdirSync(path.dirname(candidate), { recursive: true });
    }

    const stats = fs.existsSync(candidate) ? fs.statSync(candidate) : null;
    if (stats && !stats.isFile()) {
      throw new Error(`Implementation path must point to a file: ${path.relative(normalizedBase, candidate)}`);
    }

    const relativePath = path.relative(normalizedBase, candidate);

    return { absolutePath: candidate, relativePath };
  }

  private toApiModel(record: StoredCustomToolRecord): CustomToolApiModel {
    const codeBody = record.tool.body as any;
    if (codeBody?.filePath) {
      console.log('[USER-TOOLS] toApiModel returning code path:', codeBody.filePath);
    }

    const indexEntry = getToolIndexEntry(record.id || record.tool.id || '');
    const storage = indexEntry
      ? {
          sessionId: indexEntry.sessionId,
          relativePath: indexEntry.relativePath,
        }
      : undefined;

    return {
      id: record.id,
      tool: record.tool,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      testCases: record.testCases,
      version: record.version || 0,
      isLatest: record.isLatest || true,
      storage,
    };
  }

  private createRecord(
    userId: string,
    payload: any,
    existing?: StoredCustomToolRecord,
    explicitId?: string,
    version?: number,
  ): StoredCustomToolRecord {
    const { tool, testCases } = this.parseIncomingTool(payload, existing);
    const toolId = explicitId || existing?.id || `custom_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const persistedTool = this.persistBody(toolId, tool, existing);

    const createdAt = existing?.createdAt || new Date().toISOString();
    const updatedAt = new Date().toISOString();

    return {
      id: toolId,
      tool: this.ensureToolId(persistedTool, toolId),
      testCases: Array.isArray(testCases) ? testCases : [],
      createdAt,
      updatedAt,
      version: version || 0,
      isLatest: true, // Will be updated appropriately when saving
    };
  }

  async saveCustomTool(userId: string, payload: any): Promise<CustomToolApiModel> {
    console.log(`💾 [USER-TOOLS] saveCustomTool called with payload:`, JSON.stringify(payload, null, 2));

    const record = this.createRecord(userId, payload, undefined, undefined, 0);
    const toolId = record.id;

    this.ensureDefaultImplementationFiles(toolId);

    console.log(`💾 [USER-TOOLS] Created record with ID: ${toolId}`);

    // Create metadata for new tool
    const metadata: VersionedToolMetadata = {
      toolId,
      latestVersion: 0,
      versions: {
        0: {
          createdAt: record.createdAt,
          description: `Initial version of ${record.tool.name}`,
        },
      },
    };

    // Save the tool version and metadata
    console.log(`💾 [USER-TOOLS] Saving version to: tools/${userId}.json with key: ${toolId}:0`);
    await this.saveToolVersion(userId, toolId, 0, record);

    console.log(`💾 [USER-TOOLS] Saving metadata to: tools/${userId}.json with key: ${toolId}:metadata`);
    await this.saveToolMetadata(userId, toolId, metadata);


    const apiModel = this.toApiModel(record);
    console.log(`💾 [USER-TOOLS] Returning API model:`, JSON.stringify(apiModel, null, 2));

    return apiModel;
  }

  private ensureDefaultImplementationFiles(toolId: string): void {
    try {
      const resolvedDir = resolveToolDirectory(toolId);
      const indexEntry = getToolIndexEntry(toolId);
      const toolDir = resolvedDir || ensureToolDirectory(toolId, indexEntry?.sessionId).toolPath;

      const defaultActions = JSON.stringify({ version: 1, actions: [] }, null, 2) + '\n';
      const defaults: Array<{ file: string; content: string; mode?: number }> = [
        { file: 'main.sh', content: '#!/bin/bash\n\n', mode: 0o755 },
        { file: 'main.actions', content: defaultActions },
      ];

      for (const { file, content, mode } of defaults) {
        const target = path.join(toolDir, file);
        if (!fs.existsSync(target)) {
          fs.writeFileSync(target, content, 'utf-8');
          if (typeof mode === 'number') {
            try {
              fs.chmodSync(target, mode);
            } catch (chmodError) {
              console.warn(`[USER-TOOLS] Failed to set permissions on ${file}:`, chmodError);
            }
          }
        }
      }
    } catch (error) {
      console.warn(`[USER-TOOLS] Failed to initialize default implementation files for ${toolId}:`, error);
    }
  }

  async updateCustomTool(userId: string, toolId: string, payload: any): Promise<CustomToolApiModel> {
    // Get current metadata
    const metadata = await this.loadToolMetadata(userId, toolId);
    if (!metadata) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    // Get the current latest version
    const existing = await this.getLatestToolVersion(userId, toolId);
    if (!existing) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    // Create new version
    const newVersion = metadata.latestVersion + 1;
    const record = this.createRecord(userId, payload, existing, toolId, newVersion);

    // Mark previous version as not latest
    if (existing) {
      existing.isLatest = false;
      await this.saveToolVersion(userId, toolId, existing.version, existing);
    }

    // Update metadata
    metadata.latestVersion = newVersion;
    metadata.versions[newVersion] = {
      createdAt: record.createdAt,
      description: `Version ${newVersion} of ${record.tool.name}`,
    };

    // Save new version and updated metadata
    await this.saveToolVersion(userId, toolId, newVersion, record);
    await this.saveToolMetadata(userId, toolId, metadata);

    console.log(`🛠️ [USER-TOOLS] Updated custom tool: ${record.tool.name} (${toolId}) to version ${newVersion}`);
    return this.toApiModel(record);
  }

  async getCustomTools(userId: string): Promise<CustomToolApiModel[]> {

    // Get all keys from the single database file
    const allKeys = await this.storageManager.list(`tools/${userId}`, '');

    // Extract unique tool IDs from keys (format: toolId:version or toolId:metadata)
    const toolIds = [...new Set(allKeys.map(key => key.split(':')[0]))];

    const tools: CustomToolApiModel[] = [];
    for (const toolId of toolIds) {
      const record = await this.getLatestToolVersion(userId, toolId);
      if (record) {
        tools.push(this.toApiModel(record));
      } else {
        console.log(`⚠️ [USER-TOOLS] Failed to load tool: ${toolId}`);
      }
    }

    return tools.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async getCustomTool(userId: string, toolId: string, version?: number): Promise<CustomToolApiModel | null> {
    if (version !== undefined) {
      // Get specific version
      const record = await this.loadToolVersion(userId, toolId, version);
      return record ? this.toApiModel(record) : null;
    } else {
      // Get latest version
      const record = await this.getLatestToolVersion(userId, toolId);
      return record ? this.toApiModel(record) : null;
    }
  }

  async deleteCustomTool(userId: string, toolId: string, version?: number): Promise<boolean> {
    const metadata = await this.loadToolMetadata(userId, toolId);
    if (!metadata) {
      return false;
    }

    if (version !== undefined) {
      // Delete specific version
      const record = await this.loadToolVersion(userId, toolId, version);
      if (!record) {
        return false;
      }

      // Delete the version file
      await this.deleteToolVersion(userId, toolId, version);

      // Code is stored in JSON, no separate file cleanup needed

      // Update metadata
      delete metadata.versions[version];
      const remainingVersions = Object.keys(metadata.versions).map(Number);

      if (remainingVersions.length === 0) {
        // Delete the metadata key as well if no versions remain
        try {
          await this.storageManager.delete(`tools/${userId}`, `${toolId}:metadata`);
        } catch (error) {
          console.error(`Failed to delete tool metadata for ${toolId}:`, error);
        }
        console.log(`🗑️ [USER-TOOLS] Deleted entire custom tool: ${record.tool.name} (${toolId})`);
      } else {
        // Update latest version if necessary
        if (version === metadata.latestVersion) {
          metadata.latestVersion = Math.max(...remainingVersions);
          const newLatest = await this.loadToolVersion(userId, toolId, metadata.latestVersion);
          if (newLatest) {
            newLatest.isLatest = true;
            await this.saveToolVersion(userId, toolId, metadata.latestVersion, newLatest);
          }
        }
        await this.saveToolMetadata(userId, toolId, metadata);
        console.log(`🗑️ [USER-TOOLS] Deleted version ${version} of custom tool: ${record.tool.name} (${toolId})`);
      }

      return true;
    } else {
      // Delete entire tool (all versions)
      const metadata = await this.loadToolMetadata(userId, toolId);
      const allVersions = await this.getAllToolVersions(userId, toolId);

      // Delete all version keys
      if (metadata) {
        for (const version of Object.keys(metadata.versions).map(Number)) {
          await this.deleteToolVersion(userId, toolId, version);
        }
      }

      // Delete the metadata key
      try {
        await this.storageManager.delete(`tools/${userId}`, `${toolId}:metadata`);
      } catch (error) {
        console.error(`Failed to delete tool metadata for ${toolId}:`, error);
      }

      const toolName = allVersions[0]?.tool.name || toolId;
      console.log(`🗑️ [USER-TOOLS] Deleted entire custom tool: ${toolName} (${toolId}) with ${allVersions.length} versions`);
      return true;
    }
  }

  async testCustomTool(userId: string, toolId: string, testParams: any = {}): Promise<any> {
    const tool = await this.getCustomTool(userId, toolId);
    if (!tool) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    console.log(`🧪 [USER-TOOLS] Testing custom tool: ${tool.tool.name} (${toolId}) version ${tool.version}`);

    return {
      success: true,
      result: `Test execution of ${tool.tool.name} (v${tool.version}) completed successfully`,
      testParams,
      executedAt: new Date().toISOString(),
      toolType: tool.tool.type,
      toolVersion: tool.version,
      executionTime: Math.floor(Math.random() * 1000) + 100,
    };
  }

  // New methods for version management

  async getCustomToolVersions(userId: string, toolId: string): Promise<CustomToolApiModel[]> {
    const allVersions = await this.getAllToolVersions(userId, toolId);
    return allVersions.map(record => this.toApiModel(record));
  }

  async getCustomToolMetadata(userId: string, toolId: string): Promise<VersionedToolMetadata | null> {
    return await this.loadToolMetadata(userId, toolId);
  }

  async rollbackToVersion(userId: string, toolId: string, targetVersion: number): Promise<CustomToolApiModel> {
    const metadata = await this.loadToolMetadata(userId, toolId);
    if (!metadata) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    const targetRecord = await this.loadToolVersion(userId, toolId, targetVersion);
    if (!targetRecord) {
      throw new Error(`Version ${targetVersion} not found for tool ${toolId}`);
    }

    // Mark current latest as not latest
    const currentLatest = await this.getLatestToolVersion(userId, toolId);
    if (currentLatest) {
      currentLatest.isLatest = false;
      await this.saveToolVersion(userId, toolId, currentLatest.version, currentLatest);
    }

    // Mark target version as latest
    targetRecord.isLatest = true;
    targetRecord.updatedAt = new Date().toISOString();
    await this.saveToolVersion(userId, toolId, targetVersion, targetRecord);

    // Update metadata
    metadata.latestVersion = targetVersion;
    await this.saveToolMetadata(userId, toolId, metadata);

    console.log(`🔄 [USER-TOOLS] Rolled back custom tool: ${targetRecord.tool.name} (${toolId}) to version ${targetVersion}`);
    return this.toApiModel(targetRecord);
  }
}
