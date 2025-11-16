import { AgentMemoryRecord, AgentMemorySummary, AgentMemoryType } from '@aglit-ai/types';
import crypto from 'crypto';
import { Dirent, promises as fs } from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';

const VALID_MEMORY_TYPES: AgentMemoryType[] = ['website', 'path', 'entity'];
const METADATA_FILENAME = 'metadata.json';
const VALUE_FILENAME = 'value.txt';
const GROUPING_METADATA_FILENAME = 'grouping.json';
const MAX_MEMORY_VALUE_LENGTH = 100_000; // 100 KB approx, safety guard

type PersistedMemoryMetadata = AgentMemorySummary & {
  sanitizedName: string;
  sanitizedGrouping: string;
  valueLength: number;
};

type PersistedGroupingMetadata = {
  grouping: string;
  sanitizedGrouping: string;
  createdAt: string;
  updatedAt: string;
};

@singleton()
export class AgentMemoryService {
  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  async listMemories(
    agentId: string,
    filter: { type?: AgentMemoryType; grouping?: string } = {}
  ): Promise<AgentMemorySummary[]> {
    this.assertAgentId(agentId);
    const root = await this.getMemoriesRoot(agentId);

    if (!(await this.pathExists(root))) {
      return [];
    }

    const summaries: AgentMemorySummary[] = [];
    const typeDirs = await this.safeReadDir(root);

    for (const typeEntry of typeDirs) {
      if (!typeEntry.isDirectory()) {
        continue;
      }

      const type = this.tryParseMemoryType(typeEntry.name);
      if (!type) {
        continue;
      }

      if (filter.type && filter.type !== type) {
        continue;
      }

      const typeDirPath = path.join(root, typeEntry.name);
      const groupingEntries = await this.safeReadDir(typeDirPath);

      for (const groupingEntry of groupingEntries) {
        if (!groupingEntry.isDirectory()) {
          continue;
        }

        const groupingDirPath = path.join(typeDirPath, groupingEntry.name);
        const groupingMeta = await this.readGroupingMetadata(groupingDirPath);

        const memoryEntries = await this.safeReadDir(groupingDirPath);
        for (const memoryEntry of memoryEntries) {
          if (!memoryEntry.isDirectory()) {
            continue;
          }

          const memoryDirPath = path.join(groupingDirPath, memoryEntry.name);
          const metadata = await this.readMemoryMetadata(memoryDirPath);
          if (!metadata) {
            continue;
          }

          if (filter.grouping && metadata.grouping !== filter.grouping) {
            continue;
          }

          summaries.push({
            name: metadata.name,
            grouping: metadata.grouping || groupingMeta?.grouping || filter.grouping || '',
            type: metadata.type,
            createdAt: metadata.createdAt,
            updatedAt: metadata.updatedAt,
            valuePreview: metadata.valuePreview,
          });
        }
      }
    }

    // Sort newest first to make it easier to see recent updates
    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return summaries;
  }

  async viewMemory(
    agentId: string,
    typeInput: string,
    grouping: string,
    name: string
  ): Promise<AgentMemoryRecord> {
    this.assertAgentId(agentId);
    const type = this.normalizeMemoryType(typeInput);
    const { directory, metadata } = await this.resolveMemoryDirectory(agentId, {
      type,
      grouping,
      name,
      createIfMissing: false,
    });

    if (!directory || !metadata) {
      throw new Error(`Memory "${name}" not found for grouping "${grouping}" (${type})`);
    }

    const valuePath = path.join(directory, VALUE_FILENAME);
    if (!(await this.pathExists(valuePath))) {
      throw new Error(`Stored value for memory "${name}" is missing`);
    }

    const value = await fs.readFile(valuePath, 'utf8');
    return {
      ...metadata,
      value,
    };
  }

  async updateMemory(
    agentId: string,
    payload: { type: string; grouping: string; name: string; value: string }
  ): Promise<AgentMemoryRecord> {
    this.assertAgentId(agentId);

    const type = this.normalizeMemoryType(payload.type);
    const grouping = this.ensureNonEmpty(payload.grouping, 'grouping');
    const name = this.ensureNonEmpty(payload.name, 'name');
    const value = this.ensureValue(payload.value);
    const now = new Date().toISOString();

    const { directory, metadata } = await this.resolveMemoryDirectory(agentId, {
      type,
      grouping,
      name,
      createIfMissing: true,
    });

    if (!directory) {
      throw new Error('Failed to resolve memory directory');
    }

    const groupingMeta = await this.ensureGroupingMetadata(directory, grouping);

    const existingMetadata = metadata ||
      (await this.readMemoryMetadata(directory)) || {
        name,
        grouping,
        type,
        createdAt: now,
        updatedAt: now,
        valuePreview: this.createValuePreview(value),
        sanitizedName: path.basename(directory),
        sanitizedGrouping: groupingMeta.sanitizedGrouping,
        valueLength: value.length,
      };

    const updatedMetadata: PersistedMemoryMetadata = {
      ...existingMetadata,
      name,
      grouping,
      type,
      updatedAt: now,
      valuePreview: this.createValuePreview(value),
      sanitizedGrouping: groupingMeta.sanitizedGrouping,
      sanitizedName: path.basename(directory),
      valueLength: value.length,
    };

    if (!existingMetadata.createdAt) {
      updatedMetadata.createdAt = now;
    }

    await this.writeMemoryMetadata(directory, updatedMetadata);
    await fs.writeFile(path.join(directory, VALUE_FILENAME), value, 'utf8');

    await this.writeGroupingMetadata(path.dirname(directory), {
      ...groupingMeta,
      updatedAt: now,
    });

    return {
      name: updatedMetadata.name,
      grouping: updatedMetadata.grouping,
      type: updatedMetadata.type,
      createdAt: updatedMetadata.createdAt,
      updatedAt: updatedMetadata.updatedAt,
      valuePreview: updatedMetadata.valuePreview,
      value,
    };
  }

  async deleteMemory(
    agentId: string,
    typeInput: string,
    grouping: string,
    name: string
  ): Promise<void> {
    this.assertAgentId(agentId);
    const type = this.normalizeMemoryType(typeInput);

    const resolution = await this.resolveMemoryDirectory(agentId, {
      type,
      grouping,
      name,
      createIfMissing: false,
    });

    if (!resolution.directory) {
      throw new Error(`Memory "${name}" not found for grouping "${grouping}" (${type})`);
    }

    await fs.rm(resolution.directory, { recursive: true, force: true });

    // Clean up grouping directory if empty (only metadata file remains)
    await this.cleanupGroupingDirectory(path.dirname(resolution.directory));
  }

  private async cleanupGroupingDirectory(groupingDir: string): Promise<void> {
    const entries = await this.safeReadDir(groupingDir);
    const remaining = entries.filter(entry => entry.isDirectory());
    if (remaining.length === 0) {
      const groupMetaPath = path.join(groupingDir, GROUPING_METADATA_FILENAME);
      await fs.rm(groupMetaPath, { force: true }).catch(() => undefined);
      await fs.rm(groupingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async resolveMemoryDirectory(
    agentId: string,
    options: {
      type: AgentMemoryType;
      grouping: string;
      name: string;
      createIfMissing: boolean;
    }
  ): Promise<{ directory: string | null; metadata?: PersistedMemoryMetadata }> {
    const groupingDirInfo = await this.resolveGroupingDirectory(
      agentId,
      options.type,
      options.grouping,
      {
        createIfMissing: options.createIfMissing,
      }
    );

    if (!groupingDirInfo) {
      return { directory: null };
    }

    const sanitizedName = this.sanitizeSegment(options.name);
    const candidateDir = path.join(groupingDirInfo.directory, sanitizedName);

    if (await this.pathExists(candidateDir)) {
      const metadata = await this.readMemoryMetadata(candidateDir);
      if (!metadata || metadata.name === options.name) {
        return { directory: candidateDir, metadata: metadata ?? undefined };
      }
    }

    // Fallback search by metadata for persisted compatibility entries
    const metadataDir = await this.findMemoryDirectoryByMetadata(
      groupingDirInfo.directory,
      options.name
    );
    if (metadataDir) {
      const metadata = await this.readMemoryMetadata(metadataDir);
      return { directory: metadataDir, metadata: metadata || undefined };
    }

    if (!options.createIfMissing) {
      return { directory: null };
    }

    await fs.mkdir(candidateDir, { recursive: true });
    return { directory: candidateDir };
  }

  private async resolveGroupingDirectory(
    agentId: string,
    type: AgentMemoryType,
    grouping: string,
    opts: { createIfMissing: boolean }
  ): Promise<{ directory: string; metadata: PersistedGroupingMetadata } | null> {
    const root = await this.getMemoriesRoot(agentId, true);
    const typeDir = path.join(root, type);
    await fs.mkdir(typeDir, { recursive: true });

    const sanitizedGrouping = this.sanitizeSegment(grouping);
    const candidateDir = path.join(typeDir, sanitizedGrouping);

    if (await this.pathExists(candidateDir)) {
      const metadata =
        (await this.readGroupingMetadata(candidateDir)) ||
        (await this.writeGroupingMetadata(candidateDir, {
          grouping,
          sanitizedGrouping,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }));

      if (metadata.grouping === grouping) {
        return { directory: candidateDir, metadata };
      }
    }

    const metadataDir = await this.findGroupingDirectoryByMetadata(typeDir, grouping);
    if (metadataDir) {
      const metadata =
        (await this.readGroupingMetadata(metadataDir)) ||
        (await this.writeGroupingMetadata(metadataDir, {
          grouping,
          sanitizedGrouping: path.basename(metadataDir),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }));
      return { directory: metadataDir, metadata };
    }

    if (!opts.createIfMissing) {
      return null;
    }

    await fs.mkdir(candidateDir, { recursive: true });
    const metadata = await this.writeGroupingMetadata(candidateDir, {
      grouping,
      sanitizedGrouping,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    return { directory: candidateDir, metadata };
  }

  private async ensureGroupingMetadata(
    memoryDir: string,
    grouping: string
  ): Promise<PersistedGroupingMetadata> {
    const groupingDir = path.dirname(memoryDir);
    const existing = await this.readGroupingMetadata(groupingDir);
    if (existing && existing.grouping === grouping) {
      return existing;
    }

    const sanitizedGrouping = path.basename(groupingDir);
    const now = new Date().toISOString();
    return this.writeGroupingMetadata(groupingDir, {
      grouping,
      sanitizedGrouping,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  }

  private async findGroupingDirectoryByMetadata(
    typeDir: string,
    grouping: string
  ): Promise<string | null> {
    const entries = await this.safeReadDir(typeDir);
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const dirPath = path.join(typeDir, entry.name);
      const metadata = await this.readGroupingMetadata(dirPath);
      if (metadata?.grouping === grouping) {
        return dirPath;
      }
    }

    return null;
  }

  private async findMemoryDirectoryByMetadata(
    groupingDir: string,
    name: string
  ): Promise<string | null> {
    const entries = await this.safeReadDir(groupingDir);
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const dirPath = path.join(groupingDir, entry.name);
      const metadata = await this.readMemoryMetadata(dirPath);
      if (metadata?.name === name) {
        return dirPath;
      }
    }

    return null;
  }

  private async writeMemoryMetadata(
    directory: string,
    metadata: PersistedMemoryMetadata
  ): Promise<void> {
    const metadataPath = path.join(directory, METADATA_FILENAME);
    await fs.writeFile(metadataPath, JSON.stringify(metadata, null, 2), 'utf8');
  }

  private async readMemoryMetadata(directory: string): Promise<PersistedMemoryMetadata | null> {
    const metadataPath = path.join(directory, METADATA_FILENAME);
    if (!(await this.pathExists(metadataPath))) {
      return null;
    }

    try {
      const content = await fs.readFile(metadataPath, 'utf8');
      const parsed = JSON.parse(content);
      if (this.isValidPersistedMetadata(parsed)) {
        return parsed;
      }
    } catch (error) {
      console.warn(`⚠️ [AgentMemoryService] Failed to read metadata for ${directory}:`, error);
    }

    return null;
  }

  private async writeGroupingMetadata(
    directory: string,
    metadata: PersistedGroupingMetadata
  ): Promise<PersistedGroupingMetadata> {
    const metadataPath = path.join(directory, GROUPING_METADATA_FILENAME);
    await fs.writeFile(metadataPath, JSON.stringify(metadata, null, 2), 'utf8');
    return metadata;
  }

  private async readGroupingMetadata(directory: string): Promise<PersistedGroupingMetadata | null> {
    const metadataPath = path.join(directory, GROUPING_METADATA_FILENAME);
    if (!(await this.pathExists(metadataPath))) {
      return null;
    }

    try {
      const content = await fs.readFile(metadataPath, 'utf8');
      const parsed = JSON.parse(content);
      if (
        parsed &&
        typeof parsed.grouping === 'string' &&
        typeof parsed.sanitizedGrouping === 'string'
      ) {
        return parsed;
      }
    } catch (error) {
      console.warn(
        `⚠️ [AgentMemoryService] Failed to read grouping metadata for ${directory}:`,
        error
      );
    }

    return null;
  }

  private async safeReadDir(target: string): Promise<Dirent[]> {
    try {
      return await fs.readdir(target, { withFileTypes: true });
    } catch {
      return [];
    }
  }

  private async pathExists(target: string): Promise<boolean> {
    try {
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }

  private async getMemoriesRoot(agentId: string, ensure = false): Promise<string> {
    const root = this.storageManager.getFullFilePath(['agents', agentId, 'memories'], {
      ensureDirectory: ensure,
    });
    if (ensure) {
      await fs.mkdir(root, { recursive: true });
    }
    return root;
  }

  private createValuePreview(value: string): string | undefined {
    if (!value) {
      return undefined;
    }

    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }

    const preview = trimmed.length > 160 ? `${trimmed.slice(0, 157)}...` : trimmed;
    return preview.replace(/\s+/g, ' ');
  }

  private isValidPersistedMetadata(value: any): value is PersistedMemoryMetadata {
    if (!value || typeof value !== 'object') {
      return false;
    }

    if (typeof value.name !== 'string' || typeof value.grouping !== 'string') {
      return false;
    }

    if (!VALID_MEMORY_TYPES.includes(value.type)) {
      return false;
    }

    if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') {
      return false;
    }

    if (typeof value.sanitizedName !== 'string' || typeof value.sanitizedGrouping !== 'string') {
      return false;
    }

    if (typeof value.valueLength !== 'number') {
      return false;
    }

    return true;
  }

  private sanitizeSegment(input: string): string {
    const trimmed = this.ensureNonEmpty(input, 'segment');
    const normalized = trimmed.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    const replaced = normalized
      .replace(/[^\w\s.-]+/g, '-') // Keep word chars, space, dot, dash, underscore
      .replace(/[\s]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-_.]+|[-_.]+$/g, '');

    const slugBase = replaced.slice(0, 48) || 'memory';
    const hash = crypto.createHash('sha1').update(trimmed).digest('hex').slice(0, 8);
    return `${slugBase}-${hash}`.toLowerCase();
  }

  private normalizeMemoryType(input: string): AgentMemoryType {
    const normalized = input?.trim().toLowerCase();
    if (!normalized) {
      throw new Error('Memory type is required');
    }
    if (!VALID_MEMORY_TYPES.includes(normalized as AgentMemoryType)) {
      throw new Error(
        `Invalid memory type "${input}". Supported types: ${VALID_MEMORY_TYPES.join(', ')}`
      );
    }

    return normalized as AgentMemoryType;
  }

  private tryParseMemoryType(name: string): AgentMemoryType | null {
    return VALID_MEMORY_TYPES.includes(name as AgentMemoryType) ? (name as AgentMemoryType) : null;
  }

  private ensureNonEmpty(value: string, field: string): string {
    if (typeof value !== 'string') {
      throw new Error(`Memory ${field} must be a string`);
    }
    const trimmed = value.trim();
    if (!trimmed) {
      throw new Error(`Memory ${field} cannot be empty`);
    }
    if (trimmed.length > 200) {
      throw new Error(`Memory ${field} is too long (max 200 characters)`);
    }
    return trimmed;
  }

  private ensureValue(value: string): string {
    if (typeof value !== 'string') {
      throw new Error('Memory value must be a string');
    }
    if (value.length > MAX_MEMORY_VALUE_LENGTH) {
      throw new Error(
        `Memory value is too long (max ${MAX_MEMORY_VALUE_LENGTH.toLocaleString()} characters)`
      );
    }
    return value;
  }

  private assertAgentId(agentId: string): void {
    if (!agentId || typeof agentId !== 'string') {
      throw new Error('Agent ID is required for memory operations');
    }
  }
}
