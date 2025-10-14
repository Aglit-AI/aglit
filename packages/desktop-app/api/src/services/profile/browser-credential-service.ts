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
  label: string;
  siteUrl?: string;
  usernameIdentifier: string;
  passwordIdentifier: string;
  usernameSecret: EncryptedSecret;
  passwordSecret: EncryptedSecret;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

export interface BrowserCredentialSummary {
  id: string;
  profileId: string;
  label: string;
  siteUrl?: string;
  usernameIdentifier: string;
  passwordIdentifier: string;
  username: string;
  hasPassword: boolean;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

export interface CreateBrowserCredentialRequest {
  label: string;
  siteUrl?: string;
  usernameIdentifier: string;
  passwordIdentifier: string;
  username: string;
  password: string;
  notes?: string;
}

export interface UpdateBrowserCredentialRequest {
  label?: string;
  siteUrl?: string | null;
  usernameIdentifier?: string;
  passwordIdentifier?: string;
  username?: string;
  password?: string;
  notes?: string | null;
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
      label: record.label,
      siteUrl: record.siteUrl,
      usernameIdentifier: record.usernameIdentifier,
      passwordIdentifier: record.passwordIdentifier,
      username,
      hasPassword: true,
      notes: record.notes,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      lastUsedAt: record.lastUsedAt,
    };
  }

  private ensureIdentifiersAreUnique(
    profileId: string,
    usernameIdentifier: string,
    passwordIdentifier: string,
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

      if (record.usernameIdentifier === usernameIdentifier) {
        throw new Error(
          `Username identifier "${usernameIdentifier}" is already in use for this browser profile.`
        );
      }

      if (record.passwordIdentifier === passwordIdentifier) {
        throw new Error(
          `Password identifier "${passwordIdentifier}" is already in use for this browser profile.`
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
      .sort((a, b) => a.label.localeCompare(b.label))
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

    const trimmedLabel = request.label.trim();
    const trimmedUsernameIdentifier = request.usernameIdentifier.trim();
    const trimmedPasswordIdentifier = request.passwordIdentifier.trim();

    if (!trimmedLabel) {
      throw new Error('Credential label is required');
    }
    if (!trimmedUsernameIdentifier) {
      throw new Error('Username identifier is required');
    }
    if (!trimmedPasswordIdentifier) {
      throw new Error('Password identifier is required');
    }

    this.ensureIdentifiersAreUnique(
      profileId,
      trimmedUsernameIdentifier,
      trimmedPasswordIdentifier
    );

    const map = this.getProfileCredentialMap(profileId);
    const now = new Date().toISOString();

    const record: StoredBrowserCredential = {
      id: randomUUID(),
      profileId,
      label: trimmedLabel,
      siteUrl: request.siteUrl?.trim() || undefined,
      usernameIdentifier: trimmedUsernameIdentifier,
      passwordIdentifier: trimmedPasswordIdentifier,
      usernameSecret: this.encryptSecret(request.username),
      passwordSecret: this.encryptSecret(request.password),
      notes: request.notes?.trim() || undefined,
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

    const nextLabel = request.label !== undefined ? request.label.trim() : record.label;
    if (!nextLabel) {
      throw new Error('Credential label cannot be empty');
    }

    const nextUsernameIdentifier =
      request.usernameIdentifier !== undefined
        ? request.usernameIdentifier.trim()
        : record.usernameIdentifier;
    const nextPasswordIdentifier =
      request.passwordIdentifier !== undefined
        ? request.passwordIdentifier.trim()
        : record.passwordIdentifier;

    if (!nextUsernameIdentifier) {
      throw new Error('Username identifier cannot be empty');
    }
    if (!nextPasswordIdentifier) {
      throw new Error('Password identifier cannot be empty');
    }

    if (
      nextUsernameIdentifier !== record.usernameIdentifier ||
      nextPasswordIdentifier !== record.passwordIdentifier
    ) {
      this.ensureIdentifiersAreUnique(
        profileId,
        nextUsernameIdentifier,
        nextPasswordIdentifier,
        record.id
      );
    }

    record.label = nextLabel;
    record.siteUrl =
      request.siteUrl === null ? undefined : request.siteUrl?.trim() || record.siteUrl;
    record.usernameIdentifier = nextUsernameIdentifier;
    record.passwordIdentifier = nextPasswordIdentifier;

    if (request.username !== undefined) {
      record.usernameSecret = this.encryptSecret(request.username);
    }

    if (request.password !== undefined) {
      record.passwordSecret = this.encryptSecret(request.password);
    }

    record.notes =
      request.notes === null ? undefined : request.notes?.trim() ?? record.notes ?? undefined;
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

  private findCredentialByUsernameIdentifier(
    profileId: string,
    usernameIdentifier: string
  ): StoredBrowserCredential | undefined {
    const map = this.credentialsByProfile.get(profileId);
    if (!map) {
      return undefined;
    }

    for (const record of map.values()) {
      if (record.usernameIdentifier === usernameIdentifier) {
        return record;
      }
    }
    return undefined;
  }

  async resolveCredentialSecrets(
    profileId: string,
    usernameIdentifier: string,
    passwordIdentifier: string
  ): Promise<CredentialSecretResolution> {
    await this.ensureInitialized();

    const trimmedUsernameIdentifier = usernameIdentifier.trim();
    const trimmedPasswordIdentifier = passwordIdentifier.trim();

    const record = this.findCredentialByUsernameIdentifier(profileId, trimmedUsernameIdentifier);
    if (!record) {
      throw new Error(
        `No stored credential found for username identifier "${trimmedUsernameIdentifier}".`
      );
    }

    if (record.passwordIdentifier !== trimmedPasswordIdentifier) {
      throw new Error(
        `Password identifier "${trimmedPasswordIdentifier}" does not match the stored credential "${record.label}".`
      );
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

    record.lastUsedAt = new Date().toISOString();
    record.updatedAt = record.updatedAt || record.lastUsedAt;
    await this.saveProfileCredentials(profileId);
  }
}
