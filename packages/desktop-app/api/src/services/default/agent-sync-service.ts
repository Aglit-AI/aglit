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
  type ManagedBrowserProfileDefinition,
  type ManagedContainerProfileDefinition,
} from '@aglit-ai/types';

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
  private readonly publicApiBase = getManagementApiBaseUrl();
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
    if (!session?.user?.id) {
      throw new Error('Unable to determine authenticated user. Please sign in again.');
    }

    return {
      userId: session.user.id,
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

  private serializeRecord<T>(record: T): T {
    if (record === null || record === undefined) {
      return record;
    }

    if (record instanceof Date) {
      return record.toISOString() as unknown as T;
    }

    if (Array.isArray(record)) {
      return record.map(item => this.serializeRecord(item)) as unknown as T;
    }

    if (typeof record === 'object') {
      const entries = Object.entries(record as Record<string, unknown>).map(([key, value]) => [
        key,
        this.serializeRecord(value),
      ]);
      return Object.fromEntries(entries) as T;
    }

    return record;
  }

  private async collectAgents(): Promise<any[]> {
    const storedAgents =
      (await this.storageManager.get<any[]>('agents', 'list').catch(() => null)) ?? [];
    return this.serializeRecord(storedAgents);
  }

  private async collectBrowserProfiles(): Promise<any[]> {
    const profiles = await this.browserProfileService.listProfiles();
    return this.serializeRecord(profiles);
  }

  private async collectContainerProfiles(): Promise<any[]> {
    const profiles = await this.terminalProfileService.listProfiles();
    return this.serializeRecord(profiles);
  }

  private async collectCustomTools(): Promise<any[]> {
    const tools = await this.localToolsProviderService.getCustomTools();
    return this.serializeRecord(tools);
  }

  private async createAgentArchive(agentId: string): Promise<{
    buffer: Buffer;
    filename: string;
    uploadedAt: string;
    metadata: Record<string, any>;
  }> {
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

    const uploadedAt = new Date().toISOString();
    const metadata = {
      generatedAt: uploadedAt,
      agentId,
      agentName: agent.name ?? agentId,
      counts: {
        agents: 1,
        browserProfiles: browserProfiles.length,
        containerProfiles: containerProfiles.length,
        customTools: customTools.length,
        toolDirectoriesIncluded: false,
      },
    };

    const zip = new AdmZip();
    const writeJson = (entryName: string, value: unknown) => {
      zip.addFile(entryName, Buffer.from(JSON.stringify(value, null, 2), 'utf8'));
    };

    writeJson('defaults/metadata.json', metadata);
    writeJson('defaults/agents/user-agents.json', [this.serializeRecord(agent)]);
    writeJson('defaults/browsers/browser-profiles.json', browserProfiles);
    writeJson('defaults/containers/container-profiles.json', containerProfiles);
    writeJson('defaults/tools/custom-tools.json', customTools);

    const toolsRoot = this.storageManager.getFullFilePath(['tools'], { ensureParent: false });
    if (toolsRoot && fs.existsSync(toolsRoot)) {
      try {
        zip.addLocalFolder(toolsRoot, 'defaults/tools/directories');
        metadata.counts.toolDirectoriesIncluded = true;
        writeJson('defaults/metadata.json', metadata);
      } catch (error) {
        console.warn('⚠️ [AgentSync] Failed to bundle custom tool directories:', error);
      }
    }

    const timestamp = uploadedAt.replace(/[:.]/g, '-');
    const normalizedName =
      agent.name
        ?.trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || agentId;
    const filename = `${normalizedName}-agent-${timestamp}.zip`;

    return {
      buffer: zip.toBuffer(),
      filename,
      uploadedAt,
      metadata,
    };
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
    const clone = this.serializeRecord(agent);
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

    const metadata = {
      generatedAt: new Date().toISOString(),
      counts: {
        agents: agents.length,
        browserProfiles: browserProfiles.length,
        containerProfiles: containerProfiles.length,
        customTools: customTools.length,
        toolDirectoriesIncluded: false,
      },
    };

    const zip = new AdmZip();
    zip.addFile('defaults/metadata.json', Buffer.from(JSON.stringify(metadata, null, 2), 'utf8'));
    zip.addFile(
      'defaults/agents/user-agents.json',
      Buffer.from(JSON.stringify(agents, null, 2), 'utf8')
    );
    zip.addFile(
      'defaults/browsers/browser-profiles.json',
      Buffer.from(JSON.stringify(browserProfiles, null, 2), 'utf8')
    );
    zip.addFile(
      'defaults/containers/container-profiles.json',
      Buffer.from(JSON.stringify(containerProfiles, null, 2), 'utf8')
    );
    zip.addFile(
      'defaults/tools/custom-tools.json',
      Buffer.from(JSON.stringify(customTools, null, 2), 'utf8')
    );

    const toolsRoot = this.storageManager.getFullFilePath(['tools'], { ensureParent: false });
    if (toolsRoot && fs.existsSync(toolsRoot)) {
      zip.addLocalFolder(toolsRoot, 'defaults/tools/directories');
      metadata.counts.toolDirectoriesIncluded = true;
      zip.updateFile('defaults/metadata.json', Buffer.from(JSON.stringify(metadata, null, 2)));
    }

    const buffer = zip.toBuffer();
    const timestamp = metadata.generatedAt.replace(/[:.]/g, '-');
    const filename = `aglit-defaults-${timestamp}.zip`;

    return {
      buffer,
      filename,
      metadata,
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
  }> {
    const { userId, accessToken } = await this.resolveAuthContext();
    const archive = await this.createAgentArchive(agentId);
    const fetch = await this.fetchPromise;

    const uploadBody = new Uint8Array(archive.buffer);
    const response = await fetch(this.buildAgentArchiveUrl(userId, agentId), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': `${uploadBody.byteLength}`,
        Authorization: `Bearer ${accessToken}`,
        'X-AGLIT-AGENT-FILENAME': archive.filename,
      },
      body: uploadBody,
    });

    let payload: any = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const message = payload?.message || payload?.error || `Failed to publish agent ${agentId}`;
      throw new Error(message);
    }

    return {
      userId,
      agentId,
      uploadedAt: archive.uploadedAt,
      shareUrl: this.buildAgentArchiveUrl(userId, agentId),
    };
  }

  async deletePublishedAgent(agentId: string): Promise<void> {
    const { userId, accessToken } = await this.resolveAuthContext();
    const fetch = await this.fetchPromise;
    const response = await fetch(this.buildAgentArchiveUrl(userId, agentId), {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok && response.status !== 404) {
      let message: string | undefined;
      try {
        const payload = await response.json();
        message = payload?.message || payload?.error;
      } catch {
        message = await response.text();
      }
      throw new Error(message || `Failed to unpublish agent ${agentId}`);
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
