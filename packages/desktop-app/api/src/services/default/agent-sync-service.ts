import AdmZip from 'adm-zip';
import * as fs from 'fs';
import { inject, singleton } from 'tsyringe';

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
    zip.addFile(
      'defaults/metadata.json',
      Buffer.from(JSON.stringify(metadata, null, 2), 'utf8')
    );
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
}
