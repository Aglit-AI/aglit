import type { KVNamespace } from '@cloudflare/workers-types';

const FORWARD_KEY_PREFIX = 'workspace-subdomain:';
const REVERSE_KEY_PREFIX = 'workspace-subdomain-by-workspace:';
const SUBDOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const RESERVED_SUBDOMAINS = new Set(['app', 'api', 'demo', 'store', 'www']);

export type WorkspaceSubdomainRecord = {
  subdomain: string;
  workspaceId: string;
  deviceId: string;
  createdAt: string;
  updatedAt: string;
  actorEmail: string;
  actorUserId?: string;
};

export class WorkspaceSubdomainService {
  constructor(private readonly kv: KVNamespace) {}

  normalizeSubdomain(value: string): string {
    return value.trim().toLowerCase();
  }

  validateSubdomain(value: string): string | null {
    const normalized = this.normalizeSubdomain(value);
    if (!normalized) {
      return 'Subdomain is required.';
    }
    if (!SUBDOMAIN_PATTERN.test(normalized)) {
      return 'Subdomain must use lowercase letters, numbers, or hyphens.';
    }
    if (RESERVED_SUBDOMAINS.has(normalized)) {
      return 'That subdomain is reserved.';
    }
    return null;
  }

  async getBySubdomain(subdomain: string): Promise<WorkspaceSubdomainRecord | null> {
    const normalized = this.normalizeSubdomain(subdomain);
    if (!normalized) {
      return null;
    }
    const raw = await this.kv.get(`${FORWARD_KEY_PREFIX}${normalized}`, {
      cacheTtlBypass: true,
    } as any);
    if (!raw) {
      return null;
    }
    try {
      return JSON.parse(raw) as WorkspaceSubdomainRecord;
    } catch {
      return null;
    }
  }

  async getByWorkspaceId(workspaceId: string): Promise<WorkspaceSubdomainRecord | null> {
    const normalizedWorkspaceId = workspaceId.trim();
    if (!normalizedWorkspaceId) {
      return null;
    }
    const subdomain = await this.kv.get(`${REVERSE_KEY_PREFIX}${normalizedWorkspaceId}`, {
      cacheTtlBypass: true,
    } as any);
    if (!subdomain) {
      let cursor: string | undefined;
      do {
        const listed = await this.kv.list({
          prefix: FORWARD_KEY_PREFIX,
          limit: 1000,
          cursor,
        });
        for (const entry of listed.keys) {
          const raw = await this.kv.get(entry.name, {
            cacheTtlBypass: true,
          } as any);
          if (!raw) {
            continue;
          }
          try {
            const record = JSON.parse(raw) as WorkspaceSubdomainRecord;
            if (record?.workspaceId?.trim() !== normalizedWorkspaceId) {
              continue;
            }
            await this.kv.put(`${REVERSE_KEY_PREFIX}${normalizedWorkspaceId}`, record.subdomain);
            return record;
          } catch {
            // Ignore malformed records and keep scanning.
          }
        }
        cursor = listed.list_complete ? undefined : listed.cursor;
      } while (cursor);
      return null;
    }
    return this.getBySubdomain(subdomain);
  }

  async register(input: {
    subdomain: string;
    workspaceId: string;
    deviceId: string;
    actorEmail: string;
    actorUserId?: string;
  }): Promise<WorkspaceSubdomainRecord> {
    const normalizedSubdomain = this.normalizeSubdomain(input.subdomain);
    const normalizedWorkspaceId = input.workspaceId.trim();
    const normalizedDeviceId = input.deviceId.trim();

    const validationError = this.validateSubdomain(normalizedSubdomain);
    if (validationError) {
      throw new Error(validationError);
    }
    if (!normalizedWorkspaceId) {
      throw new Error('workspaceId is required.');
    }
    if (!normalizedDeviceId) {
      throw new Error('deviceId is required.');
    }

    const existingForSubdomain = await this.getBySubdomain(normalizedSubdomain);
    if (existingForSubdomain && existingForSubdomain.workspaceId !== normalizedWorkspaceId) {
      throw new Error('That subdomain is already assigned to another workspace.');
    }

    const existingForWorkspace = await this.getByWorkspaceId(normalizedWorkspaceId);
    if (existingForWorkspace && existingForWorkspace.subdomain !== normalizedSubdomain) {
      await this.kv.delete(`${FORWARD_KEY_PREFIX}${existingForWorkspace.subdomain}`);
    }

    const now = new Date().toISOString();
    const nextRecord: WorkspaceSubdomainRecord = {
      subdomain: normalizedSubdomain,
      workspaceId: normalizedWorkspaceId,
      deviceId: normalizedDeviceId,
      createdAt: existingForSubdomain?.createdAt ?? now,
      updatedAt: now,
      actorEmail: input.actorEmail.trim().toLowerCase(),
      ...(input.actorUserId?.trim() ? { actorUserId: input.actorUserId.trim() } : {}),
    };

    await Promise.all([
      this.kv.put(`${FORWARD_KEY_PREFIX}${normalizedSubdomain}`, JSON.stringify(nextRecord)),
      this.kv.put(`${REVERSE_KEY_PREFIX}${normalizedWorkspaceId}`, normalizedSubdomain),
    ]);

    return nextRecord;
  }

  async unregisterByWorkspaceId(workspaceId: string): Promise<WorkspaceSubdomainRecord | null> {
    const normalizedWorkspaceId = workspaceId.trim();
    if (!normalizedWorkspaceId) {
      throw new Error('workspaceId is required.');
    }

    const existingForWorkspace = await this.getByWorkspaceId(normalizedWorkspaceId);
    if (!existingForWorkspace) {
      return null;
    }

    await Promise.all([
      this.kv.delete(`${FORWARD_KEY_PREFIX}${existingForWorkspace.subdomain}`),
      this.kv.delete(`${REVERSE_KEY_PREFIX}${normalizedWorkspaceId}`),
    ]);

    return existingForWorkspace;
  }
}
