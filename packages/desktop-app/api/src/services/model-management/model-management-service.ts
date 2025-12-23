import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';

export type ModelProviderTransport =
  | {
      type: 'stdout';
      url: string;
      headers?: Array<{ name: string; value: string }>;
    }
  | {
      type: 'stdio';
      command: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string;
    };

export interface ModelProviderConfig {
  id: string;
  displayName: string;
  transport: ModelProviderTransport;
  models: ModelModelConfig[];
  createdAt: string;
  updatedAt: string;
}

export interface ModelModelConfig {
  id: string;
  displayName?: string;
  supportsVision?: boolean;
  isDefault?: boolean;
  isDefaultVision?: boolean;
}

interface StoredModelProviders {
  providers: ModelProviderConfig[];
}

@singleton()
export class ModelManagementService {
  private readonly storageKey = 'model-management';

  constructor(@inject('StorageManager') private storage: FileStorageManager) {}

  private async load(): Promise<StoredModelProviders> {
    const data =
      (await this.storage.get<StoredModelProviders>(this.storageKey, 'providers')) ?? null;
    if (!data || !Array.isArray(data.providers)) {
      return { providers: [] };
    }
    return data;
  }

  private async save(data: StoredModelProviders): Promise<void> {
    await this.storage.put(this.storageKey, 'providers', data);
  }

  async listProviders(): Promise<ModelProviderConfig[]> {
    const data = await this.load();
    return data.providers;
  }

  async getProvider(providerId: string): Promise<ModelProviderConfig | null> {
    const data = await this.load();
    return data.providers.find(provider => provider.id === providerId) ?? null;
  }

  async upsertProvider(input: {
    id: string;
    displayName: string;
    transport: ModelProviderTransport;
  }): Promise<ModelProviderConfig> {
    const data = await this.load();
    const now = new Date().toISOString();
    const existing = data.providers.find(provider => provider.id === input.id);
    if (existing) {
      existing.displayName = input.displayName;
      existing.transport = input.transport;
      existing.updatedAt = now;
    } else {
      data.providers.push({
        id: input.id,
        displayName: input.displayName,
        transport: input.transport,
        models: [],
        createdAt: now,
        updatedAt: now,
      });
    }
    await this.save(data);
    return (await this.getProvider(input.id))!;
  }

  async deleteProvider(providerId: string): Promise<void> {
    const data = await this.load();
    data.providers = data.providers.filter(provider => provider.id !== providerId);
    await this.save(data);
  }

  async listModels(providerId: string): Promise<ModelModelConfig[]> {
    const provider = await this.getProvider(providerId);
    return provider?.models ?? [];
  }

  async getModel(providerId: string, modelId: string): Promise<ModelModelConfig | null> {
    const provider = await this.getProvider(providerId);
    return provider?.models.find(model => model.id === modelId) ?? null;
  }

  async upsertModel(
    providerId: string,
    input: ModelModelConfig
  ): Promise<ModelModelConfig> {
    const data = await this.load();
    const provider = data.providers.find(p => p.id === providerId);
    if (!provider) {
      throw new Error(`Provider not found: ${providerId}`);
    }
    const existing = provider.models.find(model => model.id === input.id);
    if (existing) {
      Object.assign(existing, input);
    } else {
      provider.models.push(input);
    }
    provider.updatedAt = new Date().toISOString();
    await this.save(data);
    return (await this.getModel(providerId, input.id))!;
  }

  async deleteModel(providerId: string, modelId: string): Promise<void> {
    const data = await this.load();
    const provider = data.providers.find(p => p.id === providerId);
    if (!provider) return;
    provider.models = provider.models.filter(model => model.id !== modelId);
    provider.updatedAt = new Date().toISOString();
    await this.save(data);
  }
}
