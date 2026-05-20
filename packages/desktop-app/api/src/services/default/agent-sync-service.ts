import AdmZip from 'adm-zip';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';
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
  INTRO_PHRASE_ASSET_SUBDIR,
  INTRO_PHRASE_SESSION_ID,
} from '@aglit-ai/types';

import { BrowserProfileService } from '../profile/browser-profile-service';
import { DesktopAppProfileService } from '../profile/desktop-app-profile-service';
import { FileStorageManager } from '../core/file-storage-manager';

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

function serializeRecord<T>(record: T): T {
  if (record === null || record === undefined) {
    return record;
  }

  if (record instanceof Date) {
    if (Number.isNaN(record.getTime())) {
      return undefined as unknown as T;
    }
    return record.toISOString() as unknown as T;
  }

  if (Array.isArray(record)) {
    return record.map(item => serializeRecord(item)) as unknown as T;
  }

  if (typeof record === 'object') {
    return Object.fromEntries(
      Object.entries(record as Record<string, unknown>).map(([key, value]) => [
        key,
        serializeRecord(value),
      ])
    ) as T;
  }

  return record;
}

@singleton()
export class AgentSyncService {
  private readonly fetchPromise = getFetch();

  static getManagedDefaults(type: DefaultAssetType): any[] {
    return getManagedDefaults(type);
  }

  static getManagedDefaultById(type: DefaultAssetType, id: string): any | null {
    return getManagedDefaultById(type, id);
  }

  constructor(
    @inject('AgentManagementService')
    private readonly agentManagementService: unknown,
    @inject(BrowserProfileService) private readonly browserProfileService: BrowserProfileService,
    @inject(DesktopAppProfileService)
    private readonly desktopAppProfileService: DesktopAppProfileService,
    @inject('StorageManager') private readonly storageManager: FileStorageManager
  ) {}

  private getAgentManagementService(): {
    getAgent(agentId: string): Promise<AgentConfig | null>;
    getAllAgents(includeHidden?: boolean): Promise<AgentConfig[]>;
    saveAgent(agent: AgentConfig): Promise<void>;
    createAgent(agent: Omit<AgentConfig, 'id'> & { id?: string }): Promise<AgentConfig>;
  } {
    return this.agentManagementService as {
      getAgent(agentId: string): Promise<AgentConfig | null>;
      getAllAgents(includeHidden?: boolean): Promise<AgentConfig[]>;
      saveAgent(agent: AgentConfig): Promise<void>;
      createAgent(agent: Omit<AgentConfig, 'id'> & { id?: string }): Promise<AgentConfig>;
    };
  }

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

  private async collectAgents(): Promise<any[]> {
    const storedAgents =
      (await this.storageManager.get<any[]>('agents', 'list').catch(() => null)) ?? [];
    return serializeRecord(storedAgents);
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

  private async restoreIntroPhraseAssetsFromArchive(
    zip: AdmZip,
    agentIdMap: Map<string, string>
  ): Promise<void> {
    if (agentIdMap.size === 0) {
      return;
    }

    for (const [sourceAgentId, targetAgentId] of agentIdMap.entries()) {
      const prefix = `defaults/agents/intro-assets/${sourceAgentId}/`;
      const entries = zip.getEntries().filter(entry => entry.entryName.startsWith(prefix));
      if (entries.length === 0) {
        continue;
      }

      for (const entry of entries) {
        if (entry.isDirectory) {
          continue;
        }
        const relative = entry.entryName.slice(prefix.length);
        const normalized = path.normalize(relative);
        if (!normalized || normalized.startsWith('..')) {
          continue;
        }
        const targetPath = this.storageManager.getFullFilePath(
          ['agents', targetAgentId, 'sessions', INTRO_PHRASE_SESSION_ID, normalized],
          { ensureParent: true }
        );
        await fsPromises.mkdir(path.dirname(targetPath), { recursive: true });
        await fsPromises.writeFile(targetPath, entry.getData());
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

  /**
   * Normalizes imported resource names and strips legacy "[Imported]" prefixes.
   */
  private normalizeResourceName(name: string | undefined): string {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) return 'Unnamed';
    const withoutLegacyPrefix = trimmed.replace(/^\[Imported\]\s*/i, '').trim();
    return withoutLegacyPrefix || 'Unnamed';
  }

  private sanitizeAgentForImport(
    agent: AgentConfig,
    importSource: { agentId: string; sourceUrl?: string }
  ): AgentConfig {
    const clone = serializeRecord(agent);
    const originalId = clone.id;

    delete (clone as any).version;
    delete (clone as any).createdAt;
    delete (clone as any).updatedAt;
    delete (clone as any).deletedAt;

    // Preserve the imported agent ID so managed/workspace agents stay readable.
    if (originalId) {
      clone.id = originalId;
    }

    clone.name = this.normalizeResourceName(clone.name);

    // Strip remote access configs - never enabled by default on import
    clone.remoteMcpEnabled = false;
    clone.remotePublicChatEnabled = false;

    // Add import source tracking
    clone.importSource = {
      agentId: importSource.agentId,
      importedAt: new Date().toISOString(),
      sourceUrl: importSource.sourceUrl,
    };

    return clone;
  }

  /**
   * Parse archive import URLs that still use an /agents/{agentId} shape.
   */
  private parseImportUrl(url: string): { agentId: string } | null {
    try {
      const parsed = new URL(url);
      const match = parsed.pathname.match(/^\/agents\/([^/]+)\/?$/);
      if (match) {
        return { agentId: match[1] };
      }
    } catch {
      // Not a valid URL, try parsing as path
      const match = url.match(/^\/agents\/([^/]+)\/?$/);
      if (match) {
        return { agentId: match[1] };
      }
    }
    return null;
  }

  private async importAgentsFromArchive(
    zipBuffer: Buffer,
    sourceUrl?: string
  ): Promise<AgentConfig[]> {
    const zip = new AdmZip(zipBuffer);

    const parsed = sourceUrl ? this.parseImportUrl(sourceUrl) : null;
    const sourceAgentId = parsed?.agentId || 'unknown';

    await this.restoreToolDirectoriesFromArchive(zip);

    const importSource = {
      agentId: sourceAgentId,
      importedAt: new Date().toISOString(),
      sourceUrl,
    };
    await this.importProfilesFromArchive(zip, importSource);

    const parsedAgents = await this.createAgentsFromZip(zipBuffer);
    const createdAgents: AgentConfig[] = [];
    const agentIdMap = new Map<string, string>();

    for (const agent of parsedAgents) {
      const sanitized = this.sanitizeAgentForImport(agent, {
        agentId: sourceAgentId,
        sourceUrl,
      });
      const created = await this.getAgentManagementService().createAgent({
        ...(sanitized as Omit<AgentConfig, 'id'> & { id?: string }),
      });
      createdAgents.push(created);
      if (agent.id && created.id) {
        agentIdMap.set(agent.id, created.id);
      }
    }

    await this.restoreIntroPhraseAssetsFromArchive(zip, agentIdMap);

    return createdAgents;
  }

  /**
   * Import browser profiles, terminal profiles, and desktop app profiles from archive.
   */
  private async importProfilesFromArchive(
    zip: AdmZip,
    importSource: { agentId: string; importedAt: string; sourceUrl?: string }
  ): Promise<void> {
    // Import browser profiles
    const browserEntry = zip.getEntry('defaults/browsers/browser-profiles.json');
    if (browserEntry) {
      try {
        const profiles = JSON.parse(browserEntry.getData().toString('utf8'));
        console.log(
          `📥 [AgentSync] Importing ${profiles.length ?? 0} browser profiles from archive`
        );
        if (Array.isArray(profiles)) {
          for (const profile of profiles) {
            if (!profile?.id) continue;
            await this.browserProfileService.upsertImportedProfile(profile, {
              targetId: profile.id,
              nameOverride: this.normalizeResourceName(profile.name),
              importSource,
            });
          }
        }
      } catch (error) {
        console.warn('⚠️ [AgentSync] Failed to import browser profiles:', error);
      }
    }

    // Import terminal profiles (check both new and legacy paths for backward compatibility)
    const terminalEntry =
      zip.getEntry('defaults/terminals/terminal-profiles.json') ||
      zip.getEntry('defaults/containers/container-profiles.json');
    if (terminalEntry) {
      try {
        const profiles = JSON.parse(terminalEntry.getData().toString('utf8'));
        if (Array.isArray(profiles)) {
          for (const profile of profiles) {
            if (!profile?.id) continue;
            await this.storageManager.put('terminal-profiles', profile.id, {
              ...profile,
              id: profile.id,
              name: this.normalizeResourceName(profile.name),
              importSource,
            });
          }
        }
      } catch (error) {
        console.warn('⚠️ [AgentSync] Failed to import terminal profiles:', error);
      }
    }

    // Import desktop app profiles
    const desktopEntry = zip.getEntry('defaults/desktop-apps/desktop-app-profiles.json');
    if (desktopEntry) {
      try {
        const profiles = JSON.parse(desktopEntry.getData().toString('utf8'));
        if (Array.isArray(profiles)) {
          for (const profile of profiles) {
            if (!profile?.id) continue;
            await this.storageManager.put('desktop-app-profiles', profile.id, {
              ...profile,
              id: profile.id,
              name: this.normalizeResourceName(profile.name),
              importSource,
            });
          }
          // Reload profiles so the newly imported ones are available in memory
          await this.desktopAppProfileService.reloadProfiles();
        }
      } catch (error) {
        console.warn('⚠️ [AgentSync] Failed to import desktop app profiles:', error);
      }
    }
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

  /**
   * Extract profiles from archive for preview display.
   * Returns profiles keyed by their ID for easy lookup.
   */
  extractProfilesFromZip(zipBuffer: Buffer): {
    browserProfiles: Record<string, any>;
    terminalProfiles: Record<string, any>;
    desktopAppProfiles: Record<string, any>;
  } {
    const zip = new AdmZip(zipBuffer);
    const browserProfiles: Record<string, any> = {};
    const terminalProfiles: Record<string, any> = {};
    const desktopAppProfiles: Record<string, any> = {};

    // Extract browser profiles
    const browserEntry = zip.getEntry('defaults/browsers/browser-profiles.json');
    if (browserEntry) {
      try {
        const profiles = JSON.parse(browserEntry.getData().toString('utf8'));
        if (Array.isArray(profiles)) {
          for (const profile of profiles) {
            if (profile?.id) {
              browserProfiles[profile.id] = profile;
            }
          }
        }
      } catch {
        // Ignore parse errors
      }
    }

    // Extract terminal profiles (check both new and legacy paths for backward compatibility)
    const terminalEntry2 =
      zip.getEntry('defaults/terminals/terminal-profiles.json') ||
      zip.getEntry('defaults/containers/container-profiles.json');
    if (terminalEntry2) {
      try {
        const profiles = JSON.parse(terminalEntry2.getData().toString('utf8'));
        if (Array.isArray(profiles)) {
          for (const profile of profiles) {
            if (profile?.id) {
              terminalProfiles[profile.id] = profile;
            }
          }
        }
      } catch {
        // Ignore parse errors
      }
    }

    // Extract desktop app profiles
    const desktopEntry = zip.getEntry('defaults/desktop-apps/desktop-app-profiles.json');
    if (desktopEntry) {
      try {
        const profiles = JSON.parse(desktopEntry.getData().toString('utf8'));
        if (Array.isArray(profiles)) {
          for (const profile of profiles) {
            if (profile?.id) {
              desktopAppProfiles[profile.id] = profile;
            }
          }
        }
      } catch {
        // Ignore parse errors
      }
    }

    return { browserProfiles, terminalProfiles, desktopAppProfiles };
  }

  /**
   * Preview an agent from a remote URL without importing.
   * Downloads the archive, parses it, and returns the agent configs
   * without saving anything to disk.
   */
  async previewAgent(options: RemoteAgentDownloadOptions): Promise<{
    agents: AgentConfig[];
    profiles: {
      browserProfiles: Record<string, any>;
      terminalProfiles: Record<string, any>;
      desktopAppProfiles: Record<string, any>;
    };
  }> {
    const trimmedUrl = options.url?.trim();
    const resolvedUrl: string | null = trimmedUrl ?? null;

    if (!resolvedUrl) {
      throw new Error('Provide a download URL. Owner/agent public archive URLs have been sunset.');
    }

    // Get access token if available (for user-owned agents), but don't fail if not available
    // System-owned agents can be downloaded without auth
    let accessToken: string | undefined;
    try {
      const authContext = await this.resolveAuthContext();
      accessToken = authContext.accessToken;
    } catch {
      // No auth available - may still work for system-owned agents
    }

    const fetch = await this.fetchPromise;
    const headers: Record<string, string> = {
      // Explicitly request ZIP to avoid HTML page response
      Accept: 'application/zip, application/octet-stream',
    };
    if (accessToken) {
      headers['Authorization'] = `Bearer ${accessToken}`;
    }

    const response = await fetch(resolvedUrl, {
      method: 'GET',
      headers,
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

    // Validate content type before attempting to parse as ZIP
    const contentType = response.headers.get('content-type') || '';
    if (
      !contentType.includes('application/zip') &&
      !contentType.includes('application/octet-stream')
    ) {
      // Try to get error message from response body
      const text = await response.text();
      let errorMessage = 'Server returned unexpected content type';
      try {
        const json = JSON.parse(text);
        errorMessage = json?.message || json?.error || errorMessage;
      } catch {
        if (text.length < 200) {
          errorMessage = text || errorMessage;
        }
      }
      throw new Error(
        `${errorMessage} (expected ZIP archive, got ${contentType || 'unknown type'})`
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Parse agents and profiles from the ZIP - don't import anything
    const agents = await this.createAgentsFromZip(buffer);
    const profiles = this.extractProfilesFromZip(buffer);

    return { agents, profiles };
  }

  async downloadAgent(options: RemoteAgentDownloadOptions): Promise<AgentConfig[]> {
    const trimmedUrl = options.url?.trim();
    const resolvedUrl: string | null = trimmedUrl ?? null;

    if (!resolvedUrl) {
      throw new Error('Provide a download URL. Owner/agent public archive URLs have been sunset.');
    }

    // Get access token if available (for user-owned agents), but don't fail if not available
    // System-owned agents can be downloaded without auth
    let accessToken: string | undefined;
    try {
      const authContext = await this.resolveAuthContext();
      accessToken = authContext.accessToken;
    } catch {
      // No auth available - may still work for system-owned agents
    }

    const fetch = await this.fetchPromise;
    const headers: Record<string, string> = {
      // Explicitly request ZIP to avoid HTML page response
      Accept: 'application/zip, application/octet-stream',
    };
    if (accessToken) {
      headers['Authorization'] = `Bearer ${accessToken}`;
    }

    const response = await fetch(resolvedUrl, {
      method: 'GET',
      headers,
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

    // Validate content type before attempting to parse as ZIP
    const contentType = response.headers.get('content-type') || '';
    if (
      !contentType.includes('application/zip') &&
      !contentType.includes('application/octet-stream')
    ) {
      // Try to get error message from response body
      const text = await response.text();
      let errorMessage = 'Server returned unexpected content type';
      try {
        const json = JSON.parse(text);
        errorMessage = json?.message || json?.error || errorMessage;
      } catch {
        if (text.length < 200) {
          errorMessage = text || errorMessage;
        }
      }
      throw new Error(
        `${errorMessage} (expected ZIP archive, got ${contentType || 'unknown type'})`
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    return this.importAgentsFromArchive(buffer, resolvedUrl);
  }
}
