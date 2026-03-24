import * as crypto from 'crypto';
import * as fs from 'fs';
import { inject, singleton } from 'tsyringe';
import type { ApiKey } from '@aglit-ai/types';
import { deriveSubdomainHash } from '@aglit-ai/crypto';
import { getRemoteInfraConfig } from '../../config/remote-config';
import { FileStorageManager } from '../core/file-storage-manager';

type TaskWebhookConfig = {
  enabled: boolean;
  webhookUrl: string | null;
};

type TaskSlackSocketModeConfig = {
  enabled: boolean;
  appToken: string | null;
  botToken: string | null;
  updatedAt: string;
};

export type TaskSlackSocketModeStatus = {
  enabled: boolean;
  hasAppToken: boolean;
  hasBotToken: boolean;
};

export type TaskSlackSocketModeCredentials = {
  enabled: boolean;
  appToken: string | null;
  botToken: string | null;
};

const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;
const WEBHOOK_SUBDOMAIN_SEED = 'task-webhooks';

@singleton()
export class TaskWebhookService {
  private readonly CONFIG_DB = 'task-webhooks';
  private readonly CONFIG_KEY = 'config';
  private readonly API_KEYS_DB = 'task-webhook-api-keys';
  private readonly API_KEYS_KEY = 'keys';
  private readonly SLACK_SOCKET_MODE_DB = 'task-slack-socket-mode';
  private readonly SLACK_SOCKET_MODE_KEY = 'config';

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {}

  async getConfig(): Promise<TaskWebhookConfig> {
    const stored = await this.storageManager.get<TaskWebhookConfig>(this.CONFIG_DB, this.CONFIG_KEY);
    if (stored?.enabled) {
      return {
        enabled: true,
        webhookUrl: stored.webhookUrl ?? null,
      };
    }
    return { enabled: false, webhookUrl: null };
  }

  async getSlackSocketModeCredentials(): Promise<TaskSlackSocketModeCredentials> {
    const stored = await this.storageManager.get<TaskSlackSocketModeConfig>(
      this.SLACK_SOCKET_MODE_DB,
      this.SLACK_SOCKET_MODE_KEY
    );
    return {
      enabled: stored?.enabled === true,
      appToken: this.toNonEmptyString(stored?.appToken),
      botToken: this.toNonEmptyString(stored?.botToken),
    };
  }

  async getSlackSocketModeStatus(): Promise<TaskSlackSocketModeStatus> {
    const credentials = await this.getSlackSocketModeCredentials();
    return {
      enabled: credentials.enabled,
      hasAppToken: Boolean(credentials.appToken),
      hasBotToken: Boolean(credentials.botToken),
    };
  }

  async upsertSlackSocketModeConfig(input: {
    enabled?: boolean;
    appToken?: string | null;
    botToken?: string | null;
  }): Promise<TaskSlackSocketModeStatus> {
    const current = await this.getSlackSocketModeCredentials();

    const nextAppToken =
      input.appToken !== undefined ? this.toNonEmptyString(input.appToken) : current.appToken;
    const nextBotToken =
      input.botToken !== undefined ? this.toNonEmptyString(input.botToken) : current.botToken;
    const nextEnabled = input.enabled ?? current.enabled;

    const payload: TaskSlackSocketModeConfig = {
      enabled: nextEnabled === true,
      appToken: nextAppToken,
      botToken: nextBotToken,
      updatedAt: new Date().toISOString(),
    };

    await this.storageManager.put(this.SLACK_SOCKET_MODE_DB, this.SLACK_SOCKET_MODE_KEY, payload);
    return {
      enabled: payload.enabled,
      hasAppToken: Boolean(payload.appToken),
      hasBotToken: Boolean(payload.botToken),
    };
  }

  async disableSlackSocketMode(): Promise<TaskSlackSocketModeStatus> {
    return this.upsertSlackSocketModeConfig({ enabled: false });
  }

  async enable(): Promise<TaskWebhookConfig> {
    const webhookUrl = this.buildWebhookUrl();
    const config: TaskWebhookConfig = { enabled: true, webhookUrl };
    await this.storageManager.put(this.CONFIG_DB, this.CONFIG_KEY, config);
    return config;
  }

  async disable(): Promise<TaskWebhookConfig> {
    const config: TaskWebhookConfig = { enabled: false, webhookUrl: null };
    await this.storageManager.put(this.CONFIG_DB, this.CONFIG_KEY, config);
    return config;
  }

  async listApiKeys(): Promise<ApiKey[]> {
    const keys = await this.storageManager.get<ApiKey[]>(this.API_KEYS_DB, this.API_KEYS_KEY);
    return keys ?? [];
  }

  async createApiKey(name: string): Promise<ApiKey> {
    if (!name || typeof name !== 'string' || !name.trim()) {
      throw new Error('API key name is required');
    }

    const { keyId, keyValue } = this.generateSecureApiKey();
    const newApiKey: ApiKey = {
      id: keyId,
      name: name.trim(),
      key: keyValue,
      createdAt: new Date().toISOString(),
      lastUsed: undefined,
    };

    const currentKeys = await this.listApiKeys();
    const existingNames = currentKeys.map(key => key.name.toLowerCase());
    if (existingNames.includes(newApiKey.name.toLowerCase())) {
      throw new Error(`API key name "${newApiKey.name}" already exists.`);
    }

    await this.storageManager.put(this.API_KEYS_DB, this.API_KEYS_KEY, [...currentKeys, newApiKey]);
    return newApiKey;
  }

  async renameApiKey(keyId: string, name: string): Promise<ApiKey> {
    if (!name || typeof name !== 'string' || !name.trim()) {
      throw new Error('API key name is required');
    }

    const currentKeys = await this.listApiKeys();
    const targetIndex = currentKeys.findIndex(key => key.id === keyId);
    if (targetIndex === -1) {
      throw new Error(`API key ${keyId} not found.`);
    }

    const trimmedName = name.trim();
    const duplicateName = currentKeys.some(
      (key, index) => index !== targetIndex && key.name.toLowerCase() === trimmedName.toLowerCase()
    );
    if (duplicateName) {
      throw new Error(`API key name "${trimmedName}" already exists.`);
    }

    currentKeys[targetIndex] = {
      ...currentKeys[targetIndex],
      name: trimmedName,
    };

    await this.storageManager.put(this.API_KEYS_DB, this.API_KEYS_KEY, currentKeys);
    return currentKeys[targetIndex];
  }

  async deleteApiKey(keyId: string): Promise<boolean> {
    const currentKeys = await this.listApiKeys();
    const next = currentKeys.filter(key => key.id !== keyId);
    if (next.length === currentKeys.length) {
      return false;
    }
    await this.storageManager.put(this.API_KEYS_DB, this.API_KEYS_KEY, next);
    return true;
  }

  async validateApiKey(apiKey: string): Promise<ApiKey | null> {
    const keys = await this.listApiKeys();
    const match = keys.find(key => key.key === apiKey);
    if (!match) {
      return null;
    }
    match.lastUsed = new Date().toISOString();
    await this.storageManager.put(this.API_KEYS_DB, this.API_KEYS_KEY, keys);
    return match;
  }

  private buildWebhookUrl(): string {
    const baseUrl = this.resolveWebhookBaseUrl();
    const normalized = baseUrl.replace(/\/$/, '');
    return `${normalized}/remote-access/webhooks/{eventType}`;
  }

  private resolveWebhookBaseUrl(): string {
    const config = getRemoteInfraConfig();
    if (config.tunnelProviderId === 'local') {
      const port = process.env.REMOTE_WEBHOOK_PORT || '49120';
      return `http://localhost:${port}`;
    }

    const subdomainHash = this.resolveWebhookSubdomainHash();
    return `https://${subdomainHash}.${config.domainRoot}`;
  }

  private resolveWebhookSubdomainHash(): string {
    const publicKey = this.getOrCreateAppPublicKey();
    return deriveSubdomainHash(publicKey, WEBHOOK_SUBDOMAIN_SEED);
  }

  private getOrCreateAppPublicKey(): string {
    const keyPath = this.storageManager.getFullFilePath(['app-rsa-key.pem'], { ensureParent: true });
    if (fs.existsSync(keyPath)) {
      const privateKey = fs.readFileSync(keyPath, 'utf8');
      const keyObject = crypto.createPrivateKey(privateKey);
      const publicKey = crypto
        .createPublicKey(keyObject)
        .export({ type: 'spki', format: 'pem' }) as string;
      return publicKey;
    }

    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: RSA_KEY_SIZE,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicExponent: RSA_PUBLIC_EXPONENT,
    });

    fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });
    return publicKey;
  }

  private generateSecureApiKey(): { keyId: string; keyValue: string } {
    const keyId = crypto.randomUUID();
    const keyValue = crypto.randomBytes(32).toString('hex');
    return { keyId, keyValue };
  }

  private toNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
}
