import AdmZip from 'adm-zip';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';
import { getManagementApiBaseUrl } from '../../config/remote-config';
import { getFetch } from '../../utils/fetch';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../core/oauth-storage-schema';
import { UserOAuthRouter } from '../../routers/user-oauth-router';

import {
  MANAGED_AGENT_PROFILES,
  MANAGED_BROWSER_PROFILE_DEFINITIONS,
  MANAGED_CONTAINER_PROFILE_DEFINITIONS,
  type AgentConfig,
  type PublishableAgentInfo,
  validateAgentInfo,
} from '@aglit-ai/types';
import {
  buildSingleAgentArchive,
  buildDefaultsArchive,
  serializeRecord,
  type AgentArchive,
} from '@aglit-ai/published-agents';

import { AgentManagementService } from '../agent/agent-management-service';
import { BrowserProfileService } from '../profile/browser-profile-service';
import { TerminalProfileService } from '../profile/terminal-profile-service';
import { LocalToolsProviderService } from '../tool/local-tools-provider-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { PathManager } from '../../utils/path-manager';

interface DefaultArchiveResult {
  buffer: Buffer;
  filename: string;
  metadata: {
    generatedAt: string;
    counts: {
      agents: number;
      browserProfiles: number;
      containerProfiles: number;
      customTools: number;
      toolDirectoriesIncluded: boolean;
    };
  };
}

export type DefaultAssetType = 'agents' | 'browsers' | 'containers' | 'tools';

export interface RemoteAgentDownloadOptions {
  url?: string;
  ownerId?: string;
  agentId?: string;
}

const getManagedDefaults = (type: DefaultAssetType): any[] => {
  switch (type) {
    case 'agents':
      return [...MANAGED_AGENT_PROFILES];
    case 'browsers':
      return [...MANAGED_BROWSER_PROFILE_DEFINITIONS];
    case 'containers':
      return [...MANAGED_CONTAINER_PROFILE_DEFINITIONS];
    default:
      return [];
  }
};

const getManagedDefaultById = (type: DefaultAssetType, id: string): any | null => {
  const list = getManagedDefaults(type);
  return list.find((item: any) => item.id === id) ?? null;
};

@singleton()
export class AgentSyncService {
  // Get public API base lazily to ensure env vars are loaded
  private get publicApiBase(): string {
    return getManagementApiBaseUrl();
  }
  private readonly fetchPromise = getFetch();

  static getManagedDefaults(type: DefaultAssetType): any[] {
    return getManagedDefaults(type);
  }

  static getManagedDefaultById(type: DefaultAssetType, id: string): any | null {
    return getManagedDefaultById(type, id);
  }

  constructor(
    private readonly agentManagementService: AgentManagementService,
    private readonly browserProfileService: BrowserProfileService,
    private readonly terminalProfileService: TerminalProfileService,
    private readonly localToolsProviderService: LocalToolsProviderService,
    @inject('StorageManager') private readonly storageManager: FileStorageManager
  ) {}

  private async getMostRecentOAuthSession(): Promise<UserOAuthSession | null> {
    try {
      const storage = await this.storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );
      if (!storage) {
        return null;
      }
      return OAuthStorageHelper.getMostRecentSession(storage);
    } catch (error) {
      console.warn(
        '⚠️ [AgentSync] Failed to read OAuth storage:',
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  private async resolveAuthContext(): Promise<{ userId: string; accessToken: string }> {
    const accessToken = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(
      this.storageManager
    );
    if (!accessToken) {
      throw new Error('Google authentication required before publishing agents.');
    }

    const session = await this.getMostRecentOAuthSession();
    if (!session?.user?.userId) {
      // Fallback to legacy id if userId not available (will be migrated on next token refresh)
      if (!session?.user?.id) {
        throw new Error('Unable to determine authenticated user. Please sign in again.');
      }
      console.warn(
        '⚠️ [AgentSync] Using legacy user id - will be migrated to userId on next token refresh'
      );
      return {
        userId: session.user.id,
        accessToken,
      };
    }

    return {
      userId: session.user.userId,
      accessToken,
    };
  }

  private buildAgentArchiveUrl(ownerId: string, agentId: string): string {
    const trimmedOwner = ownerId.trim();
    const trimmedAgent = agentId.trim();
    if (!trimmedOwner || !trimmedAgent) {
      throw new Error('User ID and agent ID are required to build archive URL.');
    }
    return `${this.publicApiBase}/users/${encodeURIComponent(trimmedOwner)}/agents/${encodeURIComponent(trimmedAgent)}`;
  }

  private buildAgentInfoUrl(ownerId: string, agentId: string): string {
    return `${this.buildAgentArchiveUrl(ownerId, agentId)}/info`;
  }

  private async extractPublishableInfo(
    agent: AgentConfig,
    ownerId: string
  ): Promise<PublishableAgentInfo> {
    const now = new Date().toISOString();

    // Get associated profiles if configured
    let browserProfile: PublishableAgentInfo['browserProfile'];
    let terminalProfile: PublishableAgentInfo['terminalProfile'];
    let desktopAppProfile: PublishableAgentInfo['desktopAppProfile'];

    if (agent.securityConfig?.browserProfileId) {
      const profile = await this.browserProfileService.getProfile(
        agent.securityConfig.browserProfileId
      );
      if (profile) {
        browserProfile = {
          name: profile.name ?? 'Browser Profile',
          description: profile.description,
          allowedOrigins: profile.settings?.securitySettings?.allowedOrigins,
        };
      }
    }

    if (agent.securityConfig?.terminalProfileId) {
      const profile = await this.terminalProfileService.getProfile(
        agent.securityConfig.terminalProfileId
      );
      if (profile) {
        terminalProfile = {
          name: profile.name ?? 'Terminal Profile',
          description: profile.description,
        };
      }
    }

    return {
      agentId: agent.id,
      name: agent.name ?? agent.id,
      shortDescription: agent.shortDescription,
      systemPrompt: agent.systemPrompt,
      toolIds: agent.toolIds ?? [],
      examplePhrases:
        agent.examplePhrases?.map(phrase =>
          typeof phrase === 'string' ? { phrase } : { phrase: phrase.phrase }
        ) ?? [],
      categories: agent.categories ?? [],
      securityConfig: agent.securityConfig
        ? {
            browserProfileId: agent.securityConfig.browserProfileId,
            terminalProfileId: agent.securityConfig.terminalProfileId,
            desktopAppProfileId: agent.securityConfig.desktopAppProfileId,
          }
        : undefined,
      browserProfile,
      terminalProfile,
      desktopAppProfile,
      uploadedAt: now,
      ownerId,
      version: agent.version ?? 1,
      platform: process.platform,
    };
  }

  private async collectAgents(): Promise<any[]> {
    const storedAgents =
      (await this.storageManager.get<any[]>('agents', 'list').catch(() => null)) ?? [];
    return serializeRecord(storedAgents);
  }

  private async collectBrowserProfiles(): Promise<any[]> {
    const profiles = await this.browserProfileService.listProfiles();
    return serializeRecord(profiles);
  }

  private async collectContainerProfiles(): Promise<any[]> {
    const profiles = await this.terminalProfileService.listProfiles();
    return serializeRecord(profiles);
  }

  private async collectCustomTools(): Promise<any[]> {
    const tools = await this.localToolsProviderService.getCustomTools();
    return serializeRecord(tools);
  }

  private async createAgentArchive(agentId: string): Promise<AgentArchive> {
    const agent = await this.agentManagementService.getAgent(agentId);
    if (!agent) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    await this.agentManagementService.getAllAgents(true).catch(() => undefined);

    const [browserProfiles, containerProfiles, customTools] = await Promise.all([
      this.collectBrowserProfiles(),
      this.collectContainerProfiles(),
      this.collectCustomTools(),
    ]);

    // Build the base archive using the shared builder
    const archive = buildSingleAgentArchive({
      agent,
      browserProfiles,
      containerProfiles,
      customTools,
    });

    // Add tool directories if they exist (desktop-app specific feature)
    const toolsRoot = this.storageManager.getFullFilePath(['tools'], { ensureParent: false });
    if (toolsRoot && fs.existsSync(toolsRoot)) {
      try {
        const zip = new AdmZip(archive.buffer);
        zip.addLocalFolder(toolsRoot, 'defaults/tools/directories');
        archive.metadata.counts.toolDirectoriesIncluded = true;
        zip.updateFile(
          'defaults/metadata.json',
          Buffer.from(JSON.stringify(archive.metadata, null, 2), 'utf8')
        );
        return {
          ...archive,
          buffer: zip.toBuffer(),
        };
      } catch (error) {
        console.warn('⚠️ [AgentSync] Failed to bundle custom tool directories:', error);
      }
    }

    return archive;
  }

  private async copyDirectory(source: string, target: string): Promise<void> {
    await fsPromises.mkdir(target, { recursive: true });
    const entries = await fsPromises.readdir(source, { withFileTypes: true });

    for (const entry of entries) {
      const sourcePath = path.join(source, entry.name);
      const targetPath = path.join(target, entry.name);

      if (entry.isDirectory()) {
        await this.copyDirectory(sourcePath, targetPath);
      } else {
        if (fs.existsSync(targetPath)) {
          continue;
        }
        await fsPromises.mkdir(path.dirname(targetPath), { recursive: true });
        await fsPromises.copyFile(sourcePath, targetPath);
      }
    }
  }

  private async restoreToolDirectoriesFromArchive(zip: AdmZip): Promise<void> {
    const hasToolEntries = zip
      .getEntries()
      .some(entry => entry.entryName.startsWith('defaults/tools/directories/'));
    if (!hasToolEntries) {
      return;
    }

    const tempDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-agent-import-'));
    try {
      zip.extractEntryTo('defaults/tools/directories/', tempDir, true, true);
      const extractedRoot = path.join(tempDir, 'defaults', 'tools', 'directories');
      if (fs.existsSync(extractedRoot)) {
        const targetRoot = this.storageManager.getFullFilePath(['tools'], {
          ensureDirectory: true,
        });
        await this.copyDirectory(extractedRoot, targetRoot);
      }
    } catch (error) {
      console.warn('⚠️ [AgentSync] Failed to restore custom tool directories:', error);
    } finally {
      await fsPromises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private sanitizeAgentForImport(agent: AgentConfig): AgentConfig {
    const clone = serializeRecord(agent);
    delete (clone as any).id;
    delete (clone as any).version;
    delete (clone as any).createdAt;
    delete (clone as any).updatedAt;
    delete (clone as any).deletedAt;
    return clone;
  }

  private async importAgentsFromArchive(zipBuffer: Buffer): Promise<AgentConfig[]> {
    const zip = new AdmZip(zipBuffer);
    await this.restoreToolDirectoriesFromArchive(zip);
    const parsedAgents = await this.createAgentsFromZip(zipBuffer);
    const createdAgents: AgentConfig[] = [];

    for (const agent of parsedAgents) {
      const sanitized = this.sanitizeAgentForImport(agent);
      const created = await this.agentManagementService.createAgent({
        ...(sanitized as Omit<AgentConfig, 'id'> & { id?: string }),
      });
      createdAgents.push(created);
    }

    return createdAgents;
  }

  private async writeJsonFile(targetPath: string, payload: unknown): Promise<void> {
    await fsPromises.mkdir(path.dirname(targetPath), { recursive: true });
    await fsPromises.writeFile(targetPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  async exportDefaultsArchive(): Promise<DefaultArchiveResult> {
    await this.agentManagementService.getAllAgents(true).catch(() => undefined);

    const [agents, browserProfiles, containerProfiles, customTools] = await Promise.all([
      this.collectAgents(),
      this.collectBrowserProfiles(),
      this.collectContainerProfiles(),
      this.collectCustomTools(),
    ]);

    // Build the base archive using the shared builder
    const archive = buildDefaultsArchive({
      agents,
      browserProfiles,
      containerProfiles,
      customTools,
    });

    // Add tool directories if they exist (desktop-app specific feature)
    const toolsRoot = this.storageManager.getFullFilePath(['tools'], { ensureParent: false });
    if (toolsRoot && fs.existsSync(toolsRoot)) {
      const zip = new AdmZip(archive.buffer);
      zip.addLocalFolder(toolsRoot, 'defaults/tools/directories');
      archive.metadata.counts.toolDirectoriesIncluded = true;
      zip.updateFile(
        'defaults/metadata.json',
        Buffer.from(JSON.stringify(archive.metadata, null, 2), 'utf8')
      );
      return {
        buffer: zip.toBuffer(),
        filename: archive.filename,
        metadata: archive.metadata,
      };
    }

    return {
      buffer: archive.buffer,
      filename: archive.filename,
      metadata: archive.metadata,
    };
  }

  async createAgentsFromZip(zipBuffer: Buffer): Promise<AgentConfig[]> {
    const zip = new AdmZip(zipBuffer);
    const entry = zip.getEntry('defaults/agents/user-agents.json');
    if (!entry) {
      throw new Error('Zip archive is missing defaults/agents/user-agents.json');
    }

    try {
      const parsed = JSON.parse(entry.getData().toString('utf8'));
      if (!Array.isArray(parsed)) {
        throw new Error('Invalid agent data in archive');
      }
      return parsed as AgentConfig[];
    } catch (error) {
      throw new Error(
        error instanceof Error ? error.message : 'Failed to parse agents from archive'
      );
    }
  }

  async uploadAgent(agentId: string): Promise<{
    userId: string;
    agentId: string;
    uploadedAt: string;
    shareUrl: string;
    pageUrl: string;
  }> {
    const { userId, accessToken } = await this.resolveAuthContext();
    const archive = await this.createAgentArchive(agentId);
    const fetch = await this.fetchPromise;

    // Upload the archive ZIP
    const uploadBody = new Uint8Array(archive.buffer);
    const archiveResponse = await fetch(this.buildAgentArchiveUrl(userId, agentId), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': `${uploadBody.byteLength}`,
        Authorization: `Bearer ${accessToken}`,
        'X-AGLIT-AGENT-FILENAME': archive.filename,
      },
      body: uploadBody,
    });

    let archivePayload: any = null;
    try {
      archivePayload = await archiveResponse.json();
    } catch {
      archivePayload = null;
    }

    if (!archiveResponse.ok) {
      const message =
        archivePayload?.message || archivePayload?.error || `Failed to publish agent ${agentId}`;
      throw new Error(message);
    }

    // Get the agent config to extract publishable info
    const agent = await this.agentManagementService.getAgent(agentId);
    if (!agent) {
      throw new Error(`Agent ${agentId} not found`);
    }

    // Extract and validate publishable info
    const agentInfo = await this.extractPublishableInfo(agent, userId);
    const validationResult = validateAgentInfo(agentInfo);

    if (!validationResult.valid) {
      console.warn(`⚠️ [AgentSync] Agent info validation failed for ${agentId}:`, validationResult.errors);
      // Still return success for the archive, but log the validation failure
      return {
        userId,
        agentId,
        uploadedAt: archive.uploadedAt,
        shareUrl: this.buildAgentArchiveUrl(userId, agentId),
        pageUrl: '', // No page URL if validation failed
      };
    }

    // Upload the agent info JSON
    const infoResponse = await fetch(this.buildAgentInfoUrl(userId, agentId), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(validationResult.sanitized),
    });

    let infoPayload: any = null;
    try {
      infoPayload = await infoResponse.json();
    } catch {
      infoPayload = null;
    }

    if (!infoResponse.ok) {
      console.warn(
        `⚠️ [AgentSync] Failed to upload agent info for ${agentId}:`,
        infoPayload?.message || infoPayload?.error
      );
    }

    return {
      userId,
      agentId,
      uploadedAt: archive.uploadedAt,
      shareUrl: this.buildAgentArchiveUrl(userId, agentId),
      pageUrl: infoResponse.ok
        ? `https://aglit.ai/users/${encodeURIComponent(userId)}/agents/${encodeURIComponent(agentId)}`
        : '',
    };
  }

  async deletePublishedAgent(agentId: string): Promise<void> {
    const { userId, accessToken } = await this.resolveAuthContext();
    const fetch = await this.fetchPromise;

    // Delete the archive
    const archiveResponse = await fetch(this.buildAgentArchiveUrl(userId, agentId), {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!archiveResponse.ok && archiveResponse.status !== 404) {
      let message: string | undefined;
      try {
        const payload = await archiveResponse.json();
        message = payload?.message || payload?.error;
      } catch {
        message = await archiveResponse.text();
      }
      throw new Error(message || `Failed to unpublish agent ${agentId}`);
    }

    // Also delete the agent info (ignore errors, best effort)
    try {
      await fetch(this.buildAgentInfoUrl(userId, agentId), {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
    } catch {
      // Silently ignore info deletion errors
    }
  }

  async downloadAgent(options: RemoteAgentDownloadOptions): Promise<AgentConfig[]> {
    const trimmedUrl = options.url?.trim();
    let resolvedUrl: string | null = trimmedUrl ?? null;

    if (!resolvedUrl) {
      if (!options.ownerId || !options.agentId) {
        throw new Error('Provide a download URL or both ownerId and agentId.');
      }
      resolvedUrl = this.buildAgentArchiveUrl(options.ownerId, options.agentId);
    }

    const { accessToken } = await this.resolveAuthContext();
    const fetch = await this.fetchPromise;
    const response = await fetch(resolvedUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      let message: string | undefined;
      try {
        const payload = await response.json();
        message = payload?.message || payload?.error;
      } catch {
        message = await response.text();
      }
      throw new Error(message || 'Failed to download agent archive.');
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    return this.importAgentsFromArchive(buffer);
  }

  async importDefaultsArchive(zipBuffer: Buffer) {
    const workspaceRoot = PathManager.findWorkspaceRoot();
    if (!workspaceRoot) {
      throw new Error('Workspace root not found. Import is only supported in local development.');
    }

    const zip = new AdmZip(zipBuffer);
    const generatedDir = path.join(
      workspaceRoot,
      'packages',
      'types',
      'src',
      'defaults',
      'generated'
    );

    const readJsonEntry = (entryName: string) => {
      const entry = zip.getEntry(entryName);
      if (!entry) return null;
      try {
        return JSON.parse(entry.getData().toString('utf8'));
      } catch (error) {
        throw new Error(
          `Invalid JSON in ${entryName}: ${error instanceof Error ? error.message : error}`
        );
      }
    };

    const agents = readJsonEntry('defaults/agents/user-agents.json') ?? [];
    const browsers = readJsonEntry('defaults/browsers/browser-profiles.json') ?? [];
    const containers = readJsonEntry('defaults/containers/container-profiles.json') ?? [];
    const tools = readJsonEntry('defaults/tools/custom-tools.json') ?? [];

    await Promise.all([
      this.writeJsonFile(path.join(generatedDir, 'agents.generated.json'), agents),
      this.writeJsonFile(path.join(generatedDir, 'browser-profiles.generated.json'), browsers),
      this.writeJsonFile(path.join(generatedDir, 'container-profiles.generated.json'), containers),
      this.writeJsonFile(path.join(generatedDir, 'tools.generated.json'), tools),
    ]);

    const toolDirectoriesPrefix = 'defaults/tools/directories/';
    const toolEntries = zip
      .getEntries()
      .filter(
        entry =>
          entry.entryName.startsWith(toolDirectoriesPrefix) &&
          !entry.isDirectory &&
          entry.entryName.length > toolDirectoriesPrefix.length
      );

    if (toolEntries.length > 0) {
      const toolsRoot = this.storageManager.getFullFilePath(['tools'], { ensureDirectory: true });
      for (const entry of toolEntries) {
        const relativePath = entry.entryName.slice(toolDirectoriesPrefix.length);
        const destination = path.join(toolsRoot, relativePath);
        await fsPromises.mkdir(path.dirname(destination), { recursive: true });
        await fsPromises.writeFile(destination, entry.getData());
      }
    }

    return {
      counts: {
        agents: Array.isArray(agents) ? agents.length : 0,
        browserProfiles: Array.isArray(browsers) ? browsers.length : 0,
        containerProfiles: Array.isArray(containers) ? containers.length : 0,
        customTools: Array.isArray(tools) ? tools.length : 0,
      },
    };
  }
}
