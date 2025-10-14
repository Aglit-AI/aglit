import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { promises as fsPromises } from 'fs';
import { inject, injectable } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';

const ENCRYPTION_ALGORITHM = 'aes-256-gcm';
const ENCRYPTION_KEY_BYTES = 32; // 256-bit key
const ENCRYPTION_IV_BYTES = 12; // Recommended IV size for GCM

interface EncryptedSecret {
  iv: string;
  authTag: string;
  data: string;
}

interface StoredBrowserCredential {
  id: string;
  profileId: string;
  siteUrl: string;
  siteIdentifier: string;
  usernameSecret: EncryptedSecret;
  passwordSecret: EncryptedSecret;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

export interface BrowserCredentialSummary {
  id: string;
  profileId: string;
  siteUrl: string;
  siteIdentifier: string;
  username: string;
  hasPassword: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

export interface CreateBrowserCredentialRequest {
  siteUrl: string;
  username: string;
  password: string;
}

export interface UpdateBrowserCredentialRequest {
  siteUrl?: string;
  username?: string;
  password?: string;
}

export interface CredentialSecretResolution {
  username: string;
  password: string;
  credential: BrowserCredentialSummary;
}

@injectable()
export class BrowserCredentialService {
  private readonly databaseKey = 'browser-credentials';
  private credentialsByProfile: Map<string, Map<string, StoredBrowserCredential>> = new Map();
  private initializationPromise: Promise<void> | null = null;
  private encryptionKey: Buffer | null = null;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {
    void this.ensureInitialized();
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initializationPromise) {
      this.initializationPromise = this.initialize();
    }
    return this.initializationPromise;
  }

  private async initialize(): Promise<void> {
    await this.loadEncryptionKey();
    await this.loadCredentialsFromStorage();
  }

  private async loadEncryptionKey(): Promise<void> {
    if (this.encryptionKey) {
      return;
    }

    const keyPath = this.storageManager.getFullFilePath(
      ['browser-credentials', 'master.key'],
      { ensureParent: true }
    );

    try {
      const existing = await fsPromises.readFile(keyPath);
      if (existing.length === ENCRYPTION_KEY_BYTES) {
        this.encryptionKey = existing;
        return;
      }
    } catch (error) {
      // Ignore - key will be generated
      console.warn('⚠️ [BrowserCredentialService] Generating new credential encryption key.');
    }

    const key = randomBytes(ENCRYPTION_KEY_BYTES);
    await fsPromises.writeFile(keyPath, key, { mode: 0o600 });
    try {
      await fsPromises.chmod(keyPath, 0o600);
    } catch {
      // Ignore chmod failures (e.g., on Windows)
    }
    this.encryptionKey = key;
  }

  private async loadCredentialsFromStorage(): Promise<void> {
    const profileIds = await this.storageManager.list(this.databaseKey);
    for (const profileId of profileIds) {
      try {
        const stored = await this.storageManager.get<StoredBrowserCredential[]>(
          this.databaseKey,
          profileId
        );
        if (!Array.isArray(stored)) {
          continue;
        }

        const map = new Map<string, StoredBrowserCredential>();
        for (const record of stored) {
          if (!record?.id) {
            continue;
          }
          map.set(record.id, { ...record, profileId });
        }
        if (map.size > 0) {
          this.credentialsByProfile.set(profileId, map);
        }
      } catch (error) {
        console.error(
          `❌ [BrowserCredentialService] Failed to load credentials for profile ${profileId}:`,
          error
        );
      }
    }
  }

  private requireEncryptionKey(): Buffer {
    if (!this.encryptionKey) {
      throw new Error('Credential encryption key not initialized');
    }
    return this.encryptionKey;
  }

  private encryptSecret(value: string): EncryptedSecret {
    const key = this.requireEncryptionKey();
    const iv = randomBytes(ENCRYPTION_IV_BYTES);
    const cipher = createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      iv: iv.toString('base64'),
      data: encrypted.toString('base64'),
      authTag: authTag.toString('base64'),
    };
  }

  private decryptSecret(secret: EncryptedSecret): string {
    const key = this.requireEncryptionKey();
    const iv = Buffer.from(secret.iv, 'base64');
    const data = Buffer.from(secret.data, 'base64');
    const authTag = Buffer.from(secret.authTag, 'base64');

    const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf8');
  }

  private getProfileCredentialMap(profileId: string): Map<string, StoredBrowserCredential> {
    let map = this.credentialsByProfile.get(profileId);
    if (!map) {
      map = new Map();
      this.credentialsByProfile.set(profileId, map);
    }
    return map;
  }

  private async saveProfileCredentials(profileId: string): Promise<void> {
    const map = this.credentialsByProfile.get(profileId);
    if (!map || map.size === 0) {
      await this.storageManager.delete(this.databaseKey, profileId);
      this.credentialsByProfile.delete(profileId);
      return;
    }

    const serialized = Array.from(map.values()).map(record => ({
      ...record,
    }));

    await this.storageManager.put(this.databaseKey, profileId, serialized);
  }

  private toSummary(record: StoredBrowserCredential): BrowserCredentialSummary {
    let username = '';
    try {
      username = this.decryptSecret(record.usernameSecret);
    } catch (error) {
      console.warn(
        `⚠️ [BrowserCredentialService] Failed to decrypt username for credential ${record.id}:`,
        error
      );
    }

    return {
      id: record.id,
      profileId: record.profileId,
      siteUrl: record.siteUrl,
      siteIdentifier: record.siteIdentifier,
      username,
      hasPassword: true,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      lastUsedAt: record.lastUsedAt,
    };
  }

  private normalizeSite(siteUrl: string): { canonicalUrl: string; identifier: string } {
    const trimmed = siteUrl.trim();
    if (!trimmed) {
      throw new Error('Site URL is required');
    }

    const parseWithFallback = (value: string): URL => {
      try {
        return new URL(value);
      } catch {
        return new URL(`https://${value}`);
      }
    };

    const parsed = parseWithFallback(trimmed);
    const hostname = parsed.hostname.trim().toLowerCase();
    if (!hostname) {
      throw new Error(`Invalid site URL: ${siteUrl}`);
    }

    const identifier = parsed.port
      ? `${hostname}:${parsed.port}`
      : hostname;

    const canonicalUrl = parsed.origin.toLowerCase();

    return {
      canonicalUrl,
      identifier,
    };
  }

  private ensureSiteIsUnique(
    profileId: string,
    siteIdentifier: string,
    ignoreCredentialId?: string
  ): void {
    const map = this.credentialsByProfile.get(profileId);
    if (!map) {
      return;
    }

    for (const record of map.values()) {
      if (ignoreCredentialId && record.id === ignoreCredentialId) {
        continue;
      }
      if (record.siteIdentifier === siteIdentifier) {
        throw new Error(
          `Credentials already exist for this website. Update the existing entry instead of creating a duplicate.`
        );
      }
    }
  }

  async listCredentials(profileId: string): Promise<BrowserCredentialSummary[]> {
    await this.ensureInitialized();
    const map = this.credentialsByProfile.get(profileId);
    if (!map) {
      return [];
    }

    return Array.from(map.values())
      .sort((a, b) => a.siteUrl.localeCompare(b.siteUrl))
      .map(record => this.toSummary(record));
  }

  async getCredential(
    profileId: string,
    credentialId: string
  ): Promise<BrowserCredentialSummary | null> {
    await this.ensureInitialized();
    const map = this.credentialsByProfile.get(profileId);
    if (!map) {
      return null;
    }

    const record = map.get(credentialId);
    if (!record) {
      return null;
    }

    return this.toSummary(record);
  }

  async createCredential(
    profileId: string,
    request: CreateBrowserCredentialRequest
  ): Promise<BrowserCredentialSummary> {
    await this.ensureInitialized();

    const trimmedUsername = request.username?.trim() ?? '';
    if (!request.siteUrl || typeof request.siteUrl !== 'string') {
      throw new Error('Website is required to store credentials.');
    }
    if (!trimmedUsername) {
      throw new Error('Username is required.');
    }
    if (!request.password || typeof request.password !== 'string') {
      throw new Error('Password is required.');
    }

    const { canonicalUrl, identifier } = this.normalizeSite(request.siteUrl);
    this.ensureSiteIsUnique(profileId, identifier);

    const map = this.getProfileCredentialMap(profileId);
    const now = new Date().toISOString();

    const record: StoredBrowserCredential = {
      id: randomUUID(),
      profileId,
      siteUrl: canonicalUrl,
      siteIdentifier: identifier,
      usernameSecret: this.encryptSecret(trimmedUsername),
      passwordSecret: this.encryptSecret(request.password),
      createdAt: now,
      updatedAt: now,
    };

    map.set(record.id, record);
    await this.saveProfileCredentials(profileId);

    return this.toSummary(record);
  }

  async updateCredential(
    profileId: string,
    credentialId: string,
    request: UpdateBrowserCredentialRequest
  ): Promise<BrowserCredentialSummary> {
    await this.ensureInitialized();
    const map = this.credentialsByProfile.get(profileId);
    if (!map) {
      throw new Error(`No credentials stored for browser profile ${profileId}`);
    }

    const record = map.get(credentialId);
    if (!record) {
      throw new Error(`Credential not found: ${credentialId}`);
    }

    if (request.siteUrl !== undefined) {
      if (!request.siteUrl || typeof request.siteUrl !== 'string') {
        throw new Error('Website cannot be empty.');
      }
      const { canonicalUrl, identifier } = this.normalizeSite(request.siteUrl);
      this.ensureSiteIsUnique(profileId, identifier, record.id);
      record.siteUrl = canonicalUrl;
      record.siteIdentifier = identifier;
    }

    if (request.username !== undefined) {
      const trimmedUsername = request.username.trim();
      if (!trimmedUsername) {
        throw new Error('Username cannot be empty.');
      }
      record.usernameSecret = this.encryptSecret(trimmedUsername);
    }

    if (request.password !== undefined) {
      if (!request.password) {
        throw new Error('Password cannot be empty.');
      }
      record.passwordSecret = this.encryptSecret(request.password);
    }

    record.updatedAt = new Date().toISOString();

    map.set(record.id, record);
    await this.saveProfileCredentials(profileId);

    return this.toSummary(record);
  }

  async deleteCredential(profileId: string, credentialId: string): Promise<void> {
    await this.ensureInitialized();
    const map = this.credentialsByProfile.get(profileId);
    if (!map || !map.has(credentialId)) {
      throw new Error(`Credential not found: ${credentialId}`);
    }

    map.delete(credentialId);
    await this.saveProfileCredentials(profileId);
  }

  private findCredentialBySiteIdentifier(
    profileId: string,
    siteIdentifier: string
  ): StoredBrowserCredential | undefined {
    const map = this.credentialsByProfile.get(profileId);
    if (!map) {
      return undefined;
    }

    for (const record of map.values()) {
      if (record.siteIdentifier === siteIdentifier) {
        return record;
      }
    }
    return undefined;
  }

  async resolveCredentialForSite(
    profileId: string,
    siteUrl?: string,
    fallbackUrl?: string
  ): Promise<CredentialSecretResolution> {
    await this.ensureInitialized();

    const targetUrl = siteUrl?.trim() || fallbackUrl?.trim();
    if (!targetUrl) {
      throw new Error('Site URL is required to resolve stored credentials.');
    }

    const { identifier } = this.normalizeSite(targetUrl);

    let record = this.findCredentialBySiteIdentifier(profileId, identifier);
    if (!record && identifier.startsWith('www.')) {
      record = this.findCredentialBySiteIdentifier(profileId, identifier.replace(/^www\./, ''));
    }
    if (!record && identifier.includes(':')) {
      const withoutPort = identifier.split(':')[0];
      record = this.findCredentialBySiteIdentifier(profileId, withoutPort);
    }
    if (!record && !identifier.startsWith('www.')) {
      record = this.findCredentialBySiteIdentifier(profileId, `www.${identifier}`);
    }
    if (!record) {
      throw new Error(`No stored credentials found for ${targetUrl}.`);
    }

    const username = this.decryptSecret(record.usernameSecret);
    const password = this.decryptSecret(record.passwordSecret);

    return {
      username,
      password,
      credential: this.toSummary(record),
    };
  }

  async markCredentialUsed(profileId: string, credentialId: string): Promise<void> {
    await this.ensureInitialized();
    const map = this.credentialsByProfile.get(profileId);
    if (!map) {
      return;
    }

    const record = map.get(credentialId);
    if (!record) {
      return;
    }

    const now = new Date().toISOString();
    record.lastUsedAt = now;
    record.updatedAt = now;
    await this.saveProfileCredentials(profileId);
  }
}
