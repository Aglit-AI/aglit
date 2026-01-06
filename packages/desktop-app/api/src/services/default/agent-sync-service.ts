import AdmZip from 'adm-zip';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { delay, inject, singleton } from 'tsyringe';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../../config/app-scheme';
import { getManagementApiBaseUrl, getAgentStoreBaseUrl } from '../../config/remote-config';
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
  type AgentScenario,
  type PublishableAgentInfo,
  INTRO_PHRASE_ASSET_SUBDIR,
  INTRO_PHRASE_SESSION_ID,
  validateAgentInfo,
} from '@aglit-ai/types';
import {
  buildSingleAgentArchive,
  serializeRecord,
  type AgentArchive,
} from '@aglit-ai/published-agents';

import { AgentManagementService } from '../agent/agent-management-service';
import { AgentScenarioService } from '../agent/agent-scenario-service';
import { readAgentMemories } from '../agent/agent-memory-storage';
import { BrowserProfileService } from '../profile/browser-profile-service';
import { DesktopAppProfileService } from '../profile/desktop-app-profile-service';
import { TerminalProfileService } from '../profile/terminal-profile-service';
import { LocalToolsProviderService } from '../tool/local-tools-provider-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { inferMimeTypeFromPath } from '../tool/first-party-providers/file/file-tool-service';
import { resolveToolDirectory } from '../tool/shared/tool-filesystem';

export type DefaultAssetType = 'agents' | 'browsers' | 'containers' | 'tools';

export interface RemoteAgentDownloadOptions {
  url?: string;
  ownerId?: string;
  agentId?: string;
}

const MAX_AGENT_PICTURE_BYTES = 1024 * 1024;

/**
 * Normalize agent store URLs to the canonical API endpoint.
 * Handles various URL formats users might enter:
 * - http://localhost:7173/agents/{agentId} (local store frontend on Vite port)
 * - https://store.aglit.ai/agents/{agentId} (production store page)
 * - Already-correct API URLs are passed through unchanged.
 *
 * For localhost URLs, we redirect to the configured store API (which may be
 * on a different port, e.g., wrangler dev on 8788 vs Vite on 7173).
 */
function normalizeAgentStoreUrl(url: string): string {
  try {
    const parsed = new URL(url);
    // Match pattern: /agents/{agentId} (but not /api/agents/...)
    const agentMatch = parsed.pathname.match(/^\/agents\/([^/]+)\/?$/);
    if (agentMatch) {
      const agentId = agentMatch[1];
      // Convert to the canonical store API URL (env-configured)
      const storeBase = getAgentStoreBaseUrl();
      const normalizedUrl = `${storeBase}/agents/${agentId}`;
      if (url !== normalizedUrl) {
        console.log(`[AgentSync] Normalized URL: ${url} -> ${normalizedUrl}`);
      }
      return normalizedUrl;
    }
  } catch {
    // Invalid URL, return as-is
  }
  return url;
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
    @inject(delay(() => AgentManagementService))
    private readonly agentManagementService: AgentManagementService,
    @inject(AgentScenarioService) private readonly agentScenarioService: AgentScenarioService,
    @inject(BrowserProfileService) private readonly browserProfileService: BrowserProfileService,
    @inject(TerminalProfileService) private readonly terminalProfileService: TerminalProfileService,
    @inject(DesktopAppProfileService)
    private readonly desktopAppProfileService: DesktopAppProfileService,
    @inject(LocalToolsProviderService)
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

  private buildAgentPictureUrl(ownerId: string, agentId: string): string {
    return `${this.buildAgentArchiveUrl(ownerId, agentId)}/picture`;
  }

  private resolveAgentPicturePath(agentId: string, picture: string): string | null {
    const trimmed = picture.trim();
    if (!trimmed) return null;

    if (isAnySessionAssetUri(trimmed)) {
      const stripped = stripAnySessionAssetScheme(trimmed);
      if (!stripped) return null;
      const segments = stripped.split('/').filter(Boolean);
      if (segments.length < 5) return null;
      const [root, uriAgentId, rootLabel, sessionId, ...rest] = segments;
      if (root !== 'agents' || rootLabel !== 'sessions' || uriAgentId !== agentId) {
        return null;
      }
      if (rest.length === 0) return null;
      return this.storageManager.getFullFilePath(
        ['agents', uriAgentId, 'sessions', sessionId, ...rest],
        { ensureParent: false }
      );
    }

    if (trimmed.startsWith('/session-assets/')) {
      const withoutPrefix = trimmed.replace(/^\/+/, '').slice('session-assets/'.length);
      const segments = withoutPrefix.split('/').map(seg => decodeURIComponent(seg)).filter(Boolean);
      if (segments.length < 3) return null;
      const [uriAgentId, sessionId, ...rest] = segments;
      if (uriAgentId !== agentId || rest.length === 0) return null;
      return this.storageManager.getFullFilePath(
        ['agents', uriAgentId, 'sessions', sessionId, ...rest],
        { ensureParent: false }
      );
    }

    return null;
  }

  private async loadAgentPicturePayload(
    agentId: string,
    picture: string
  ): Promise<FormData | null> {
    const resolvedPath = this.resolveAgentPicturePath(agentId, picture);
    if (!resolvedPath) return null;

    const stats = await fsPromises.stat(resolvedPath).catch(() => null);
    if (!stats || !stats.isFile()) return null;
    if (stats.size <= 0 || stats.size > MAX_AGENT_PICTURE_BYTES) return null;

    const mimeType = inferMimeTypeFromPath(resolvedPath);
    if (!mimeType.startsWith('image/')) return null;

    const fileBuffer = await fsPromises.readFile(resolvedPath);
    let resizedBuffer: Buffer;
    try {
      const sharp = require('sharp');
      resizedBuffer = await sharp(fileBuffer)
        .resize(100, 100, { fit: 'cover' })
        .png({ compressionLevel: 9 })
        .toBuffer();
    } catch (error) {
      console.warn('⚠️ [AgentSync] Failed to resize agent picture:', error);
      return null;
    }

    if (resizedBuffer.byteLength <= 0 || resizedBuffer.byteLength > MAX_AGENT_PICTURE_BYTES) {
      return null;
    }

    const formData = new FormData();
    formData.append(
      'image',
      new Blob([new Uint8Array(resizedBuffer)], { type: 'image/png' }),
      'agent-picture.png'
    );
    return formData;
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

    if (agent.securityConfig?.desktopAppProfileId) {
      const profile = await this.desktopAppProfileService.getProfile(
        agent.securityConfig.desktopAppProfileId
      );
      if (profile) {
        desktopAppProfile = {
          name: profile.name ?? 'Desktop App Profile',
          description: profile.description,
        };
      }
    }

    // Read agent memories
    const memories = await readAgentMemories(agent.id);

    // Extract provider/model from providerSettings
    const provider = agent.providerSettings?.chatProvider;
    const model = agent.providerSettings?.chatModel;
    const visionProvider = agent.providerSettings?.visionProvider;
    const visionModel = agent.providerSettings?.visionModel;

    return {
      agentId: agent.id,
      name: agent.name ?? agent.id,
      shortDescription: agent.shortDescription,
      picture:
        typeof agent.picture === 'string' && agent.picture.trim().match(/^https?:\/\//)
          ? agent.picture.trim()
          : undefined,
      systemPrompt: agent.systemPrompt,
      provider,
      providerSettings: {
        chatProvider: provider,
        chatModel: model,
        visionProvider,
        visionModel,
      },
      toolIds: agent.toolIds ?? [],
      examplePhrases:
        agent.examplePhrases?.map(phrase =>
          typeof phrase === 'string' ? { phrase } : { phrase: phrase.phrase }
        ) ?? [],
      categories: agent.categories ?? [],
      memories: memories ?? undefined,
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

  private async collectTerminalProfiles(): Promise<any[]> {
    const profiles = await this.terminalProfileService.listProfiles();
    return serializeRecord(profiles);
  }

  private async collectCustomTools(): Promise<any[]> {
    const tools = await this.localToolsProviderService.getCustomTools();
    return serializeRecord(tools);
  }

  private async collectScenarios(agentId: string): Promise<AgentScenario[]> {
    try {
      return await this.agentScenarioService.list(agentId);
    } catch (error) {
      console.warn('⚠️ [AgentSync] Failed to collect scenarios:', error);
      return [];
    }
  }

  private computeAllowedToolIds(agent: AgentConfig, scenarios: AgentScenario[]): Set<string> {
    const allowed = new Set<string>();
    (agent.toolIds || []).forEach(id => {
      if (typeof id === 'string' && id.trim()) {
        allowed.add(id.trim());
      }
    });
    scenarios.forEach(scenario => {
      const toolId = (scenario as any).toolId;
      if (typeof toolId === 'string' && toolId.trim()) {
        allowed.add(toolId.trim());
      }
    });
    return allowed;
  }

  private filterCustomToolsByIds(customTools: any[], allowedToolIds: Set<string>): any[] {
    if (allowedToolIds.size === 0) {
      return [];
    }
    return (customTools || []).filter(record => {
      const id = (record?.id as string) || (record?.tool?.id as string);
      return typeof id === 'string' && allowedToolIds.has(id);
    });
  }

  private async addAllowedToolDirectoriesToZip(
    zip: AdmZip,
    allowedToolIds: Set<string>
  ): Promise<boolean> {
    if (allowedToolIds.size === 0) {
      return false;
    }

    const toolsRoot = this.storageManager.getFullFilePath(['tools'], { ensureParent: false });
    if (!toolsRoot || !fs.existsSync(toolsRoot)) {
      return false;
    }

    let added = false;
    for (const toolId of allowedToolIds) {
      const toolDir = resolveToolDirectory(toolId);
      if (!toolDir || !fs.existsSync(toolDir)) {
        continue;
      }
      const relative = path.relative(toolsRoot, toolDir);
      if (!relative || relative.startsWith('..')) {
        continue;
      }
      const normalizedRelative = relative.split(path.sep).join('/');
      try {
        zip.addLocalFolder(toolDir, `defaults/tools/directories/${normalizedRelative}`);
        added = true;
      } catch (error) {
        console.warn(`⚠️ [AgentSync] Failed to bundle tool directory for ${toolId}:`, error);
      }
    }

    return added;
  }

  private addScenarioManifestToZip(zip: AdmZip, scenarios: AgentScenario[]): void {
    zip.addFile(
      'defaults/scenarios/manifest.json',
      Buffer.from(JSON.stringify(serializeRecord(scenarios), null, 2), 'utf8')
    );
  }

  private async addScenarioDirectoriesToZip(
    zip: AdmZip,
    agentId: string,
    scenarios: AgentScenario[]
  ): Promise<boolean> {
    if (!Array.isArray(scenarios) || scenarios.length === 0) {
      return false;
    }

    let added = false;
    for (const scenario of scenarios) {
      const scenarioId = scenario.id?.trim();
      if (!scenarioId) continue;

      const explicitScenarioDir = this.storageManager.getFullFilePath(
        ['agents', agentId, 'scenarios', scenarioId],
        { ensureParent: false }
      );
      const toolId = (scenario as any).toolId as string | undefined;
      const toolDir = toolId ? resolveToolDirectory(toolId) : null;
      const sourceDir =
        (explicitScenarioDir && fs.existsSync(explicitScenarioDir) && explicitScenarioDir) ||
        (toolDir && fs.existsSync(toolDir) ? toolDir : null);
      if (!sourceDir) continue;

      try {
        zip.addLocalFolder(sourceDir, `defaults/scenarios/directories/${scenarioId}`);
        added = true;
      } catch (error) {
        console.warn(`⚠️ [AgentSync] Failed to bundle scenario directory ${scenarioId}:`, error);
      }
    }

    return added;
  }

  private async createAgentArchive(agentId: string): Promise<AgentArchive> {
    const agent = await this.agentManagementService.getAgent(agentId);
    if (!agent) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    await this.agentManagementService.getAllAgents(true).catch(() => undefined);

    const [browserProfiles, terminalProfiles, customTools, scenarios] = await Promise.all([
      this.collectBrowserProfiles(),
      this.collectTerminalProfiles(),
      this.collectCustomTools(),
      this.collectScenarios(agentId),
    ]);

    const allowedToolIds = this.computeAllowedToolIds(agent, scenarios);
    const filteredCustomTools = this.filterCustomToolsByIds(customTools, allowedToolIds);

    // Build the base archive using the shared builder
    const archive = buildSingleAgentArchive({
      agent,
      browserProfiles,
      terminalProfiles,
      customTools: filteredCustomTools,
      scenarios,
    });

    const zip = new AdmZip(archive.buffer);
    let updated = false;

    // Add tool directories if they exist (desktop-app specific feature)
    try {
      const toolDirsAdded = await this.addAllowedToolDirectoriesToZip(zip, allowedToolIds);
      if (toolDirsAdded) {
        archive.metadata.counts.toolDirectoriesIncluded = true;
        updated = true;
      }
    } catch (error) {
      console.warn('⚠️ [AgentSync] Failed to bundle custom tool directories:', error);
    }

    // Add scenarios (manifest + directories)
    try {
      this.addScenarioManifestToZip(zip, scenarios);
      updated = true;
      const scenarioDirsAdded = await this.addScenarioDirectoriesToZip(zip, agentId, scenarios);
      if (scenarioDirsAdded) {
        archive.metadata.counts.scenarioDirectoriesIncluded = true;
        updated = true;
      }
    } catch (error) {
      console.warn('⚠️ [AgentSync] Failed to bundle scenarios:', error);
    }

    // Add intro phrase audio assets if present
    const introSessionPath = this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', INTRO_PHRASE_SESSION_ID],
      { ensureParent: false }
    );
    const introAssetsPath = path.join(introSessionPath, INTRO_PHRASE_ASSET_SUBDIR);
    if (introAssetsPath && fs.existsSync(introAssetsPath)) {
      try {
        zip.addLocalFolder(
          introAssetsPath,
          `defaults/agents/intro-assets/${agentId}/${INTRO_PHRASE_ASSET_SUBDIR}`
        );
        updated = true;
      } catch (error) {
        console.warn('⚠️ [AgentSync] Failed to bundle intro phrase audio assets:', error);
      }
    }

    if (updated) {
      zip.updateFile(
        'defaults/metadata.json',
        Buffer.from(JSON.stringify(archive.metadata, null, 2), 'utf8')
      );
      return {
        ...archive,
        buffer: zip.toBuffer(),
      };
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

  private readScenarioManifestFromArchive(zip: AdmZip): AgentScenario[] {
    const entry = zip.getEntry('defaults/scenarios/manifest.json');
    if (!entry) {
      return [];
    }
    try {
      const parsed = JSON.parse(entry.getData().toString('utf8'));
      return Array.isArray(parsed) ? (parsed as AgentScenario[]) : [];
    } catch (error) {
      console.warn('⚠️ [AgentSync] Failed to parse scenario manifest:', error);
      return [];
    }
  }

  private async restoreScenarioDirectoriesFromArchive(
    zip: AdmZip,
    agentIdMap: Map<string, string>
  ): Promise<void> {
    if (agentIdMap.size === 0) {
      return;
    }

    const scenarios = this.readScenarioManifestFromArchive(zip);
    if (scenarios.length === 0) {
      return;
    }

    const targetAgentId = agentIdMap.values().next().value;
    if (!targetAgentId) {
      return;
    }

    const tempDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-scenarios-import-'));
    try {
      zip.extractEntryTo('defaults/scenarios/directories/', tempDir, true, true);
      const extractedRoot = path.join(tempDir, 'defaults', 'scenarios', 'directories');
      if (fs.existsSync(extractedRoot)) {
        const scenarioDirs = await fsPromises.readdir(extractedRoot, { withFileTypes: true });
        for (const dir of scenarioDirs) {
          if (!dir.isDirectory()) continue;
          const sourcePath = path.join(extractedRoot, dir.name);
          const targetPath = this.storageManager.getFullFilePath(
            ['agents', targetAgentId, 'scenarios', dir.name],
            { ensureDirectory: true }
          );
          await this.copyDirectory(sourcePath, targetPath);
        }
      }

      // Persist manifest to storage for the target agent
      const manifestPath = this.storageManager.getFullFilePath(
        ['agents', targetAgentId, 'scenarios', 'manifest.json'],
        { ensureParent: true }
      );
      await fsPromises.writeFile(manifestPath, JSON.stringify(serializeRecord(scenarios), null, 2), 'utf8');

      // Store scenarios via service for UI/launchers
      await this.agentScenarioService.replaceAll(targetAgentId, scenarios);
    } catch (error) {
      console.warn('⚠️ [AgentSync] Failed to restore scenarios from archive:', error);
    } finally {
      await fsPromises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async restoreToolDirectoriesFromArchive(
    zip: AdmZip,
    importPrefix?: string
  ): Promise<void> {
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

        // If we have an import prefix, copy tools to prefixed subdirectories
        if (importPrefix) {
          const toolDirs = await fsPromises.readdir(extractedRoot, { withFileTypes: true });
          for (const toolDir of toolDirs) {
            if (!toolDir.isDirectory()) continue;
            const prefixedToolId = `${importPrefix}${toolDir.name}`;
            const sourcePath = path.join(extractedRoot, toolDir.name);
            const targetPath = path.join(targetRoot, prefixedToolId);
            await this.copyDirectory(sourcePath, targetPath);
          }
        } else {
          await this.copyDirectory(extractedRoot, targetRoot);
        }
      }
    } catch (error) {
      console.warn('⚠️ [AgentSync] Failed to restore custom tool directories:', error);
    } finally {
      await fsPromises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Generates a unique prefix for imported resources to avoid conflicts.
   * Format: imported:{agentId}:
   */
  private generateImportPrefix(agentId: string): string {
    // Use short version of agent ID for the prefix (agent IDs are UUIDs)
    const shortAgent = agentId.slice(0, 12);
    return `imported:${shortAgent}:`;
  }

  /**
   * Prefixes a resource ID for import, preserving null/undefined values.
   */
  private prefixResourceId(id: string | undefined, prefix: string): string | undefined {
    if (!id) return id;
    return `${prefix}${id}`;
  }

  /**
   * Adds [Imported] prefix to a name, preserving original if already prefixed.
   */
  private prefixResourceName(name: string | undefined): string {
    if (!name) return '[Imported] Unnamed';
    if (name.startsWith('[Imported]')) return name;
    return `[Imported] ${name}`;
  }

  private sanitizeAgentForImport(
    agent: AgentConfig,
    importPrefix: string,
    importSource: { agentId: string; sourceUrl?: string }
  ): AgentConfig {
    const clone = serializeRecord(agent);

    delete (clone as any).id;
    delete (clone as any).version;
    delete (clone as any).createdAt;
    delete (clone as any).updatedAt;
    delete (clone as any).deletedAt;

    // Add [Imported] prefix to name
    clone.name = this.prefixResourceName(clone.name);

    // Update security config with prefixed profile IDs
    if (clone.securityConfig) {
      const prefixedBrowser = this.prefixResourceId(
        clone.securityConfig.browserProfileId,
        importPrefix
      );
      const prefixedTerminal = this.prefixResourceId(
        clone.securityConfig.terminalProfileId,
        importPrefix
      );
      const prefixedDesktopApp = this.prefixResourceId(
        clone.securityConfig.desktopAppProfileId,
        importPrefix
      );
      clone.securityConfig = {
        ...clone.securityConfig,
        ...(prefixedBrowser && { browserProfileId: prefixedBrowser }),
        ...(prefixedTerminal && { terminalProfileId: prefixedTerminal }),
        ...(prefixedDesktopApp && { desktopAppProfileId: prefixedDesktopApp }),
      };
    }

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
   * Parse import URL to extract agent ID.
   * Store format: https://store.aglit.ai/agents/{agentId}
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

    // Parse source URL to get agent ID for import prefix
    const parsed = sourceUrl ? this.parseImportUrl(sourceUrl) : null;
    const sourceAgentId = parsed?.agentId || 'unknown';
    const importPrefix = this.generateImportPrefix(sourceAgentId);

    // Restore tool directories with prefixed paths
    await this.restoreToolDirectoriesFromArchive(zip, importPrefix);

    // Import profiles from archive with prefixed IDs and import source tracking
    const importSource = {
      agentId: sourceAgentId,
      importedAt: new Date().toISOString(),
      sourceUrl,
    };
    await this.importProfilesFromArchive(zip, importPrefix, importSource);

    const parsedAgents = await this.createAgentsFromZip(zipBuffer);
    const createdAgents: AgentConfig[] = [];
    const agentIdMap = new Map<string, string>();

    for (const agent of parsedAgents) {
      const sanitized = this.sanitizeAgentForImport(agent, importPrefix, {
        agentId: sourceAgentId,
        sourceUrl,
      });
      const created = await this.agentManagementService.createAgent({
        ...(sanitized as Omit<AgentConfig, 'id'> & { id?: string }),
      });
      createdAgents.push(created);
      if (agent.id && created.id) {
        agentIdMap.set(agent.id, created.id);
      }
    }

    await this.restoreIntroPhraseAssetsFromArchive(zip, agentIdMap);
    await this.restoreScenarioDirectoriesFromArchive(zip, agentIdMap);

    return createdAgents;
  }

  /**
   * Import browser profiles, terminal profiles, and desktop app profiles from archive
   * with prefixed IDs, [Imported] names, and import source tracking.
   */
  private async importProfilesFromArchive(
    zip: AdmZip,
    importPrefix: string,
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
            const prefixedId = `${importPrefix}${profile.id}`;
            const prefixedName = this.prefixResourceName(profile.name);

            await this.browserProfileService.upsertImportedProfile(profile, {
              targetId: prefixedId,
              nameOverride: prefixedName,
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
            const prefixedId = `${importPrefix}${profile.id}`;
            const prefixedName = this.prefixResourceName(profile.name);

            // Store terminal profile with prefixed ID, name, and import source
            await this.storageManager.put('terminal-profiles', prefixedId, {
              ...profile,
              id: prefixedId,
              name: prefixedName,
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
            const prefixedId = `${importPrefix}${profile.id}`;
            const prefixedName = this.prefixResourceName(profile.name);

            // Store desktop app profile with prefixed ID, name, and import source
            await this.storageManager.put('desktop-app-profiles', prefixedId, {
              ...profile,
              id: prefixedId,
              name: prefixedName,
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

  async uploadAgent(agentId: string): Promise<{
    userId: string;
    agentId: string;
    localAgentId: string;
    publicAgentId: string;
    uploadedAt: string;
    shareUrl: string;
    pageUrl: string;
  }> {
    const { userId, accessToken } = await this.resolveAuthContext();
    const archive = await this.createAgentArchive(agentId);
    const fetch = await this.fetchPromise;

    const uploadUrl = this.buildAgentArchiveUrl(userId, agentId);
    console.log('📤 [AgentSync] Uploading agent archive', {
      agentId,
      userId,
      uploadUrl,
      hasAccessToken: !!accessToken,
      accessTokenPrefix: accessToken?.slice(0, 20),
    });

    // Upload the archive ZIP
    const uploadBody = new Uint8Array(archive.buffer);
    const archiveResponse = await fetch(uploadUrl, {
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
      console.error('❌ [AgentSync] Upload failed', {
        status: archiveResponse.status,
        statusText: archiveResponse.statusText,
        uploadUrl,
        userId,
        response: archivePayload,
      });
      const message =
        archivePayload?.message || archivePayload?.error || `Failed to publish agent ${agentId}`;
      throw new Error(message);
    }

    // Extract the publicAgentId from the API response
    const publicAgentId = archivePayload?.publicAgentId ?? '';

    // Construct URLs locally using the configured store base URL
    // This ensures URLs work correctly in both dev and prod environments
    const storeBaseUrl = getAgentStoreBaseUrl();
    const shareUrl = publicAgentId ? `${storeBaseUrl}/agents/${publicAgentId}` : '';
    const pageUrl = publicAgentId ? `${storeBaseUrl}/agents/${publicAgentId}` : '';

    // Get the agent config to extract publishable info
    const agent = await this.agentManagementService.getAgent(agentId);
    if (!agent) {
      throw new Error(`Agent ${agentId} not found`);
    }

    // Extract and validate publishable info
    const agentInfo = await this.extractPublishableInfo(agent, userId);
    const validationResult = validateAgentInfo(agentInfo);

    if (!validationResult.valid) {
      console.warn(
        `⚠️ [AgentSync] Agent info validation failed for ${agentId}:`,
        validationResult.errors
      );
      // Still return success for the archive, but log the validation failure
      return {
        userId,
        agentId,
        localAgentId: agentId,
        publicAgentId,
        uploadedAt: archive.uploadedAt,
        shareUrl,
        pageUrl: '', // No page URL if validation failed
      };
    }

    let pictureUrl: string | null = null;
    if (agent.picture && publicAgentId) {
      try {
        const picturePayload = await this.loadAgentPicturePayload(agentId, agent.picture);
        if (picturePayload) {
          const pictureResponse = await fetch(
            this.buildAgentPictureUrl(userId, publicAgentId),
            {
              method: 'PUT',
              headers: {
                Authorization: `Bearer ${accessToken}`,
              },
              body: picturePayload,
            }
          );

          if (pictureResponse.ok) {
            const pictureJson = await pictureResponse.json().catch(() => null);
            if (pictureJson && typeof pictureJson.pictureUrl === 'string') {
              pictureUrl = pictureJson.pictureUrl;
            }
          } else {
            const errorText = await pictureResponse.text().catch(() => '');
            console.warn(
              `⚠️ [AgentSync] Failed to upload agent picture for ${agentId}:`,
              errorText || pictureResponse.statusText
            );
          }
        }
      } catch (error) {
        console.warn(`⚠️ [AgentSync] Agent picture upload failed for ${agentId}:`, error);
      }
    }

    const sanitizedInfo = validationResult.sanitized
      ? {
          ...validationResult.sanitized,
          ...(pictureUrl ? { picture: pictureUrl } : {}),
        }
      : validationResult.sanitized;

    // Upload the agent info JSON - use publicAgentId in the URL
    const infoResponse = await fetch(this.buildAgentInfoUrl(userId, publicAgentId), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(sanitizedInfo),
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
      localAgentId: agentId,
      publicAgentId,
      uploadedAt: archive.uploadedAt,
      shareUrl,
      pageUrl: infoResponse.ok ? pageUrl : '',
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
    let resolvedUrl: string | null = trimmedUrl ?? null;

    if (!resolvedUrl) {
      if (!options.ownerId || !options.agentId) {
        throw new Error('Provide a download URL or both ownerId and agentId.');
      }
      resolvedUrl = this.buildAgentArchiveUrl(options.ownerId, options.agentId);
    }

    // Normalize store URLs (e.g., localhost frontend) to canonical API endpoint
    resolvedUrl = normalizeAgentStoreUrl(resolvedUrl);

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
    let resolvedUrl: string | null = trimmedUrl ?? null;

    if (!resolvedUrl) {
      if (!options.ownerId || !options.agentId) {
        throw new Error('Provide a download URL or both ownerId and agentId.');
      }
      resolvedUrl = this.buildAgentArchiveUrl(options.ownerId, options.agentId);
    }

    // Normalize store URLs (e.g., localhost frontend) to canonical API endpoint
    resolvedUrl = normalizeAgentStoreUrl(resolvedUrl);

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
