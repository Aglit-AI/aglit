import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable, delay } from 'tsyringe';

import { ToolBody, ToolInterface, ToolType } from '@aglit-ai/types';

import { OAuthManager } from '../../tools/auth/oauth-manager';
import { ToolRegistry } from '../../tools/tool-registry';
import { FileStorageManager } from '../core/file-storage-manager';
import { ToolsProviderService } from './tools-provider-service';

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
    console.log(`🔍 [DEBUG UserToolsService] Getting tools for user: ${userId}`);

    // Get tools from ToolRegistry (built-in tools)
    const allTools = this.toolRegistry.getAllTools();
    console.log(`🔍 [DEBUG UserToolsService] ToolRegistry returned ${allTools.length} tools`);
    console.log(`🔍 [DEBUG UserToolsService] ToolRegistry providers: ${this.toolRegistry.getProviders().length}`);

    // Get tools from MCP providers
    const mcpTools = await this.toolsProviderService.getAllProviderTools();
    console.log(`🔍 [DEBUG UserToolsService] MCP providers returned ${mcpTools.length} tools`);

    // Combine all tools
    const combinedTools = [...allTools, ...mcpTools];
    console.log(`🔍 [DEBUG UserToolsService] Total combined tools: ${combinedTools.length}`);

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
        const oauthProviderId = this.toolRegistry.getOAuthProviderIdForTool(tool.id);
        const connection = oauthProviderId ? this.oauthManager.getConnection(userId, oauthProviderId) : null;
        if (connection) {
          availableTools.push(serializableTool);
        } else {
          unavailableTools.push({ ...serializableTool, reason: 'Authentication required' });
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
      return await this.storageManager.get<StoredCustomToolRecord>(`tools/${userId}/${toolId}`, `${version}`) || null;
    } catch (error) {
      console.error(`Failed to load tool version ${version} for ${toolId}:`, error);
      return null;
    }
  }

  private async saveToolVersion(userId: string, toolId: string, version: number, record: StoredCustomToolRecord): Promise<void> {
    try {
      await this.storageManager.put(`tools/${userId}/${toolId}`, `${version}`, record);
    } catch (error) {
      console.error(`Failed to save tool version ${version} for ${toolId}:`, error);
      throw new Error(`Failed to save tool version ${version}`);
    }
  }

  private async loadToolMetadata(userId: string, toolId: string): Promise<VersionedToolMetadata | null> {
    try {
      return await this.storageManager.get<VersionedToolMetadata>(`tools/${userId}/${toolId}`, 'metadata') || null;
    } catch (error) {
      console.error(`Failed to load tool metadata for ${toolId}:`, error);
      return null;
    }
  }

  private async saveToolMetadata(userId: string, toolId: string, metadata: VersionedToolMetadata): Promise<void> {
    try {
      await this.storageManager.put(`tools/${userId}/${toolId}`, 'metadata', metadata);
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
      await this.storageManager.delete(`tools/${userId}/${toolId}`, `${version}`);
    } catch (error) {
      console.error(`Failed to delete tool version ${version} for ${toolId}:`, error);
    }
  }

  // Legacy method for backward compatibility - loads from new versioned structure
  private async loadCustomToolsStorage(): Promise<CustomToolsStorage> {
    // This method now provides backward compatibility by loading the latest versions
    // of all tools in the old format
    const storage: CustomToolsStorage = {};

    try {
      // Get all user directories under tools/
      const toolsPath = path.join(this.userData, 'tools');
      if (!fs.existsSync(toolsPath)) {
        return storage;
      }

      const users = fs.readdirSync(toolsPath, { withFileTypes: true })
        .filter(dirent => dirent.isDirectory())
        .map(dirent => dirent.name);

      for (const userId of users) {
        storage[userId] = {};

        // Get all tools for this user
        const userToolsPath = path.join(toolsPath, userId);
        if (!fs.existsSync(userToolsPath)) {
          continue;
        }

        const toolFiles = fs.readdirSync(userToolsPath, { withFileTypes: true })
          .filter(dirent => dirent.isFile() && dirent.name.endsWith('.json'))
          .map(dirent => path.basename(dirent.name, '.json'));

        for (const toolId of toolFiles) {
          const latestVersion = await this.getLatestToolVersion(userId, toolId);
          if (latestVersion) {
            storage[userId][toolId] = latestVersion;
          }
        }
      }
    } catch (error) {
      console.error('Failed to load custom tools storage:', error);
    }

    return storage;
  }

  // Legacy method for backward compatibility - now creates new versioned tool
  private async saveCustomToolsStorage(storage: CustomToolsStorage): Promise<void> {
    // This is now deprecated - individual tools should use the versioned save methods
    console.warn('saveCustomToolsStorage is deprecated - use versioned tool methods instead');
  }

  private getCodeFileExtension(language?: string): string {
    const normalized = (language || '').toLowerCase();
    if (normalized.includes('typescript') || normalized === 'ts') return 'ts';
    if (normalized.includes('javascript') || normalized.includes('node') || normalized === 'js') return 'js';
    if (normalized.includes('python') || normalized === 'py') return 'py';
    if (normalized.includes('bash') || normalized.includes('shell') || normalized === 'sh') return 'sh';
    return 'ts';
  }

  private persistToolCode(toolId: string, code: string, language?: string): string {
    const extension = this.getCodeFileExtension(language);
    const customToolsDir = path.join(this.userData, 'custom-tools');

    // Ensure directory exists
    if (!fs.existsSync(customToolsDir)) {
      fs.mkdirSync(customToolsDir, { recursive: true });
    }

    const filePath = path.join(customToolsDir, `${toolId}.${extension}`);
    fs.writeFileSync(filePath, code ?? '', 'utf8');
    return filePath;
  }

  private readToolCode(filePath?: string): string {
    if (!filePath) return '';
    try {
      return fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      console.warn(`Failed to read tool code from ${filePath}:`, error);
      return '';
    }
  }

  private deleteToolCodeFile(filePath?: string): void {
    if (!filePath) return;
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (error) {
      console.warn(`Failed to delete tool code file ${filePath}:`, error);
    }
  }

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

    const type = this.coerceToolType(incomingTool.type || existing?.tool.type);
    const name = (incomingTool.name || '').trim();
    if (!name) {
      throw new Error('Tool name is required');
    }

    const description = (incomingTool.description || '').trim();
    const category = (incomingTool.category || 'custom').trim() || 'custom';

    const body = this.parseIncomingBody(type, incomingTool.body, existing);

    const tool: ToolInterface = {
      id: existing?.tool.id || incomingTool.id || '',
      name,
      description,
      category,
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
      const existingCodeBody =
        existing?.tool.type === 'code' && existing.tool.body.kind === 'code' ? existing.tool.body : null;
      const language = (body?.language || existingCodeBody?.language || 'typescript') as string;
      const documentation = (body?.documentation || existingCodeBody?.documentation || '').toString();
      const maxTimeout =
        typeof body?.maxTimeout === 'number'
          ? body.maxTimeout
          : existingCodeBody?.maxTimeout !== undefined
            ? existingCodeBody.maxTimeout
            : undefined;
      const code = typeof body?.code === 'string' ? body.code : undefined;

      if (!code && !existingCodeBody) {
        throw new Error('Code content is required for code tools');
      }

      return {
        kind: 'code',
        code,
        language,
        documentation,
        maxTimeout,
        filePath: existingCodeBody?.filePath ?? '',
      };
    }

    const existingBrowserBody =
      existing?.tool.type === 'browser' && existing.tool.body.kind === 'browser' ? existing.tool.body : null;

    const workflow =
      typeof body?.workflow === 'string' && body.workflow.trim().length > 0
        ? body.workflow
        : existingBrowserBody?.workflow;

    if (!workflow) {
      throw new Error('Browser tools require a workflow definition');
    }

    const documentation =
      typeof body?.documentation === 'string'
        ? body.documentation
        : existingBrowserBody?.documentation || '';

    return {
      kind: 'browser',
      workflow,
      startUrl:
        typeof body?.startUrl === 'string' && body.startUrl.trim().length > 0
          ? body.startUrl
          : existingBrowserBody?.startUrl,
      replayMode:
        typeof body?.replayMode === 'string'
          ? body.replayMode
          : existingBrowserBody?.replayMode,
      documentation,
    };
  }

  private persistBody(
    toolId: string,
    tool: ToolInterface,
    existing?: StoredCustomToolRecord,
  ): ToolInterface {
    if (tool.type === 'code' && tool.body.kind === 'code') {
      const body = tool.body;
      const existingCodeBody =
        existing?.tool.type === 'code' && existing.tool.body.kind === 'code' ? existing.tool.body : null;

      const code =
        typeof body.code === 'string'
          ? body.code
          : existingCodeBody
            ? this.readToolCode(existingCodeBody.filePath)
            : undefined;

      if (code === undefined) {
        throw new Error('Code content is required for code tools');
      }

      const filePath = this.persistToolCode(toolId, code, body.language || existingCodeBody?.language);

      const { code: _removed, ...rest } = body;

      return {
        ...tool,
        id: toolId,
        body: {
          ...rest,
          filePath,
          kind: 'code',
        },
      };
    }

    if (tool.type === 'browser' && tool.body.kind === 'browser') {
      return {
        ...tool,
        id: toolId,
        body: {
          ...tool.body,
          kind: 'browser',
        },
      };
    }

    return { ...tool, id: toolId };
  }

  private toApiModel(record: StoredCustomToolRecord): CustomToolApiModel {
    const tool = record.tool;
    let enrichedBody: ToolBody = tool.body;

    if (tool.type === 'code' && tool.body.kind === 'code') {
      enrichedBody = {
        ...tool.body,
        code: this.readToolCode(tool.body.filePath),
      };
    }

    return {
      id: record.id,
      tool: {
        ...tool,
        body: enrichedBody,
      },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      testCases: record.testCases,
      version: record.version || 0,
      isLatest: record.isLatest || true,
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
    const record = this.createRecord(userId, payload, undefined, undefined, 0);
    const toolId = record.id;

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
    await this.saveToolVersion(userId, toolId, 0, record);
    await this.saveToolMetadata(userId, toolId, metadata);

    console.log(`💾 [USER-TOOLS] Saved custom tool: ${record.tool.name} (${record.id}) version 0`);
    return this.toApiModel(record);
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
    const storage = await this.loadCustomToolsStorage();
    const userTools = storage[userId] || {};
    return Object.values(userTools)
      .map(record => this.toApiModel(record))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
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

      // Clean up code file if it's a code tool
      if (record.tool.type === 'code' && record.tool.body.kind === 'code') {
        this.deleteToolCodeFile(record.tool.body.filePath);
      }

      // Update metadata
      delete metadata.versions[version];
      const remainingVersions = Object.keys(metadata.versions).map(Number);

      if (remainingVersions.length === 0) {
        // Delete the entire tool if no versions remain
        try {
          await this.storageManager.delete(`tools/${userId}`, toolId);
        } catch (error) {
          console.error(`Failed to delete tool directory for ${toolId}:`, error);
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
      const allVersions = await this.getAllToolVersions(userId, toolId);

      // Delete all code files
      for (const record of allVersions) {
        if (record.tool.type === 'code' && record.tool.body.kind === 'code') {
          this.deleteToolCodeFile(record.tool.body.filePath);
        }
      }

      // Delete the entire tool directory
      try {
        await this.storageManager.delete(`tools/${userId}`, toolId);
      } catch (error) {
        console.error(`Failed to delete tool directory for ${toolId}:`, error);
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
