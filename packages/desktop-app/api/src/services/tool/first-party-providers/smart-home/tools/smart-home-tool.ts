import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import WebSocket from 'ws';

import { SystemSettingsService } from '../../../../system-settings-service';
import { HomeAssistantService } from '../../../../core/home-assistant-service';
import { SmartHomeCredentialStore } from '../../../../core/smart-home-credential-store';
import { ToolExecutionContext } from '../../../tool-provider-types';

type SmartHomeSettings = {
  baseUrl?: string;
  accessToken?: string;
};

type HomeAssistantEntityState = {
  entity_id: string;
  state: string;
  attributes?: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
};

type HomeAssistantDeviceEntry = {
  id: string;
  name?: string | null;
  name_by_user?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  area_id?: string | null;
};

type HomeAssistantEntityRegistryEntry = {
  entity_id: string;
  device_id?: string | null;
  disabled_by?: string | null;
  hidden_by?: string | null;
  domain?: string | null;
  original_name?: string | null;
};

const DEFAULT_BASE_URL = 'http://localhost:8123';

const buildTextResponse = (summary: string, payload: Record<string, unknown>): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: `${summary}\n\n${JSON.stringify(payload, null, 2)}`,
    },
  ],
});

const buildErrorResponse = (summary: string, details?: Record<string, unknown>): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: details ? `${summary}\n\n${JSON.stringify(details, null, 2)}` : summary,
    },
  ],
  isError: true,
});

export class SmartHomeTool {
  get id(): string {
    return 'p1_smart_home';
  }

  get name(): string {
    return 'p1_smart_home';
  }

  get displayName(): string {
    return 'Smart Home (Home Assistant)';
  }

  get description(): string {
    return 'Control Home Assistant locally (default http://localhost:8123) to list devices and call services.';
  }

  get categories(): string[] {
    return ['Smart Home', 'Automation'];
  }

  get providerId(): string {
    return 'smart-home';
  }

  get autoExecute(): boolean {
    return false;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = args.action as string | undefined;
    if (!action) {
      return buildErrorResponse('Action is required.');
    }

    try {
      switch (action) {
        case 'configure':
          return await this.configure(args);
        case 'get_config':
          return await this.getConfig();
        case 'status':
          return await this.status();
        case 'list_devices':
          return await this.listDevices(args);
        case 'list_discovered':
          return await this.listDiscovered();
        case 'call_service':
          return await this.callService(args);
        default:
          return buildErrorResponse(`Unknown action: ${action}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return buildErrorResponse(`Smart home tool failed: ${message}`);
    }
  }

  private getSettingsService(): SystemSettingsService {
    return container.resolve(SystemSettingsService);
  }

  private getHomeAssistantService(): HomeAssistantService {
    return container.resolve(HomeAssistantService);
  }

  private async resolveSettings(): Promise<SmartHomeSettings> {
    const settingsService = this.getSettingsService();
    const settings = await settingsService.getSettings();
    const stored = (settings.smartHomeSettings ?? {}) as SmartHomeSettings;
    const credentials = await this.getCredentialStore().getToken();

    return {
      baseUrl: process.env.AGLIT_HOME_ASSISTANT_URL?.trim() || stored.baseUrl || DEFAULT_BASE_URL,
      accessToken: process.env.AGLIT_HOME_ASSISTANT_TOKEN?.trim() || credentials || undefined,
    };
  }

  private normalizeBaseUrl(value: string): string {
    const trimmed = value.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error('baseUrl must include http:// or https://');
    }
    return trimmed.replace(/\/+$/, '');
  }

  private async configure(args: Record<string, any>): Promise<CallToolResult> {
    const baseUrl = args.baseUrl ? this.normalizeBaseUrl(String(args.baseUrl)) : undefined;
    const accessTokenProvided = Object.prototype.hasOwnProperty.call(args, 'accessToken');
    const accessToken = accessTokenProvided ? String(args.accessToken || '').trim() : undefined;

    const settingsService = this.getSettingsService();
    const existing = (await settingsService.getSetting<SmartHomeSettings>('smartHomeSettings')) || {};
    const { accessToken: _storedToken, ...rest } = existing;
    const nextSettings: SmartHomeSettings = {
      ...rest,
      ...(baseUrl ? { baseUrl } : {}),
    };

    await settingsService.updateSettings({ smartHomeSettings: nextSettings });
    if (accessTokenProvided) {
      await this.getCredentialStore().setToken(accessToken || '');
    }

    const hasToken = !!(await this.getCredentialStore().getToken());
    return buildTextResponse('Smart home settings updated.', {
      action: 'configure',
      success: true,
      baseUrl: nextSettings.baseUrl || DEFAULT_BASE_URL,
      hasToken,
      message: 'Settings saved. Access token is stored locally.',
    });
  }

  private async getConfig(): Promise<CallToolResult> {
    const settings = await this.resolveSettings();
    const hasToken = !!(await this.getCredentialStore().getToken());
    return buildTextResponse('Smart home settings loaded.', {
      action: 'get_config',
      success: true,
      baseUrl: settings.baseUrl || DEFAULT_BASE_URL,
      hasToken,
    });
  }

  private async status(): Promise<CallToolResult> {
    const { baseUrl } = await this.resolveSettings();
    await this.ensureHomeAssistantRunning(baseUrl);
    const settings = await this.resolveSettings();
    const status = settings.accessToken
      ? await this.requestHomeAssistant('/api/', 'GET')
      : { requiresAuth: true, message: 'Home Assistant is running but requires auth.' };

    return buildTextResponse('Home Assistant status fetched.', {
      action: 'status',
      success: true,
      baseUrl,
      status,
    });
  }

  private async listDevices(args: Record<string, any>): Promise<CallToolResult> {
    const { baseUrl } = await this.ensureConfig();
    await this.ensureHomeAssistantRunning(baseUrl);

    const limit = Number.isFinite(Number(args.limit)) ? Math.max(1, Number(args.limit)) : 25;
    const cursorValue = args.cursor !== undefined ? Number(args.cursor) : NaN;
    const startIndex = Number.isFinite(cursorValue) ? Math.max(0, cursorValue) : 0;

    const [devices, entityRegistry, entityStates] = await Promise.all([
      this.requestHomeAssistantWebsocket('config/device_registry/list'),
      this.requestHomeAssistantWebsocket('config/entity_registry/list'),
      this.requestHomeAssistant('/api/states', 'GET'),
    ]);

    const deviceEntries = (devices as HomeAssistantDeviceEntry[]).slice();
    deviceEntries.sort((a, b) => (a.name_by_user || a.name || '').localeCompare(b.name_by_user || b.name || ''));

    const entityRegistryEntries = entityRegistry as HomeAssistantEntityRegistryEntry[];
    const entityStateMap = new Map(
      (entityStates as HomeAssistantEntityState[]).map(entity => [entity.entity_id, entity])
    );

    const entitiesByDevice = new Map<string, HomeAssistantEntityRegistryEntry[]>();
    const unassigned: HomeAssistantEntityRegistryEntry[] = [];
    for (const entry of entityRegistryEntries) {
      if (entry.device_id) {
        const list = entitiesByDevice.get(entry.device_id) ?? [];
        list.push(entry);
        entitiesByDevice.set(entry.device_id, list);
      } else {
        unassigned.push(entry);
      }
    }

    const pagedDevices = deviceEntries.slice(startIndex, startIndex + limit);
    const nextCursor =
      startIndex + limit < deviceEntries.length ? String(startIndex + limit) : undefined;

    const mappedDevices = pagedDevices.map(device => {
      const entities = (entitiesByDevice.get(device.id) ?? []).map(entry =>
        this.buildEntitySummary(entry, entityStateMap)
      );
      return {
        device_id: device.id,
        name: device.name_by_user || device.name || 'Unnamed device',
        manufacturer: device.manufacturer || undefined,
        model: device.model || undefined,
        entities,
        recommended: this.buildRecommendedServices(entities),
      };
    });

    if (startIndex === 0 && unassigned.length > 0) {
      mappedDevices.unshift({
        device_id: 'unassigned',
        name: 'Unassigned entities',
        manufacturer: undefined,
        model: undefined,
        entities: unassigned.map(entry => this.buildEntitySummary(entry, entityStateMap)),
        recommended: [],
      });
    }

    return buildTextResponse('Devices fetched.', {
      action: 'list_devices',
      success: true,
      baseUrl,
      nextCursor,
      devices: mappedDevices,
    });
  }

  private async listDiscovered(): Promise<CallToolResult> {
    const { baseUrl } = await this.ensureConfig();
    await this.ensureHomeAssistantRunning(baseUrl);

    const discoveredFlows = await this.requestHomeAssistantWebsocket(
      'config_entries/flow/progress'
    );

    return buildTextResponse('Discovered flows fetched.', {
      action: 'list_discovered',
      success: true,
      baseUrl,
      discoveredFlows,
    });
  }

  private buildEntitySummary(
    entry: HomeAssistantEntityRegistryEntry,
    entityStateMap: Map<string, HomeAssistantEntityState>
  ): Record<string, unknown> {
    const entity = entityStateMap.get(entry.entity_id);
    const attributes = entity?.attributes ?? {};
    const domain = entry.entity_id.split('.')[0] || entry.domain || 'unknown';
    const capabilities = this.extractCapabilities(domain, attributes);

    return {
      entity_id: entry.entity_id,
      domain,
      state: entity?.state ?? 'unknown',
      capabilities,
    };
  }

  private extractCapabilities(domain: string, attributes: Record<string, unknown>): Record<string, unknown> {
    const capabilities: Record<string, unknown> = {};

    const supportedColorModes = Array.isArray(attributes.supported_color_modes)
      ? attributes.supported_color_modes
      : Array.isArray(attributes.color_modes)
        ? attributes.color_modes
        : undefined;
    if (supportedColorModes) {
      capabilities.color_modes = supportedColorModes;
    }

    const effectList = Array.isArray(attributes.effect_list) ? attributes.effect_list : undefined;
    if (effectList) {
      capabilities.effect_list = effectList;
    }

    if (typeof attributes.min_mireds === 'number') {
      capabilities.min_mireds = attributes.min_mireds;
    }
    if (typeof attributes.max_mireds === 'number') {
      capabilities.max_mireds = attributes.max_mireds;
    }

    if (domain === 'light') {
      capabilities.supports_on_off = true;
      capabilities.brightness = typeof attributes.brightness === 'number' || supportedColorModes;
      capabilities.temperature = typeof attributes.color_temp === 'number' || attributes.min_mireds;
    }

    if (domain === 'switch') {
      capabilities.supports_on_off = true;
    }

    return capabilities;
  }

  private buildRecommendedServices(entities: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
    const domains = new Set(
      entities.map(entity => (typeof entity.domain === 'string' ? entity.domain : '')).filter(Boolean)
    );
    const recommended: Array<Record<string, unknown>> = [];

    if (domains.has('light')) {
      recommended.push({
        domain: 'light',
        service: 'turn_on',
        fields: ['entity_id', 'brightness', 'rgb_color', 'effect', 'color_temp'],
      });
      recommended.push({
        domain: 'light',
        service: 'turn_off',
        fields: ['entity_id'],
      });
    }

    if (domains.has('switch')) {
      recommended.push({ domain: 'switch', service: 'turn_on', fields: ['entity_id'] });
      recommended.push({ domain: 'switch', service: 'turn_off', fields: ['entity_id'] });
    }

    return recommended;
  }

  private async callService(args: Record<string, any>): Promise<CallToolResult> {
    const domain = args.domain ? String(args.domain).trim() : '';
    const service = args.service ? String(args.service).trim() : '';
    if (!domain || !service) {
      return buildErrorResponse('domain and service are required for call_service.');
    }

    const { baseUrl } = await this.ensureConfig();
    await this.ensureHomeAssistantRunning(baseUrl);
    const entityId = args.entityId ? String(args.entityId).trim() : '';
    const entityIds = Array.isArray(args.entityIds)
      ? args.entityIds.map((id: any) => String(id)).filter(Boolean)
      : [];

    const data: Record<string, unknown> =
      args.data && typeof args.data === 'object' ? { ...args.data } : {};

    if (entityIds.length > 0) {
      data.entity_id = entityIds;
    } else if (entityId) {
      data.entity_id = entityId;
    }

    const result = (await this.requestHomeAssistant(
      `/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`,
      'POST',
      data
    )) as HomeAssistantEntityState[];

    return buildTextResponse(`Service ${domain}.${service} called.`, {
      action: 'call_service',
      success: true,
      baseUrl,
      domain,
      service,
      result,
      message: 'Service call dispatched.',
    });
  }

  private async ensureConfig(): Promise<SmartHomeSettings> {
    const settings = await this.resolveSettings();
    if (!settings.accessToken) {
      throw new Error(
        'Home Assistant access token not configured. Use action=configure or set AGLIT_HOME_ASSISTANT_TOKEN.'
      );
    }
    return settings;
  }

  private async ensureHomeAssistantRunning(baseUrl?: string): Promise<void> {
    if (!baseUrl) {
      return;
    }
    await this.getHomeAssistantService().ensureRunning(baseUrl);
  }

  private async requestHomeAssistant(
    path: string,
    method: 'GET' | 'POST',
    body?: Record<string, unknown>,
    authRequired = true
  ): Promise<any> {
    const settings = authRequired ? await this.ensureConfig() : await this.resolveSettings();
    const baseUrl = this.normalizeBaseUrl(settings.baseUrl || DEFAULT_BASE_URL);
    const url = new URL(path, baseUrl);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (settings.accessToken) {
      headers.Authorization = `Bearer ${settings.accessToken}`;
    }

    const response = await fetch(url.toString(), {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      if (!authRequired && response.status === 401) {
        const payload = await response.text();
        try {
          return JSON.parse(payload);
        } catch {
          return { requiresAuth: true, status: response.status, body: payload };
        }
      }
      const errorText = await response.text();
      throw new Error(`Home Assistant error ${response.status}: ${errorText}`);
    }

    return response.json();
  }

  private async requestHomeAssistantWebsocket(commandType: string): Promise<any> {
    const settings = await this.ensureConfig();
    const baseUrl = this.normalizeBaseUrl(settings.baseUrl || DEFAULT_BASE_URL);
    const wsUrl = baseUrl.replace(/^http/i, 'ws') + '/api/websocket';

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const requestId = 1;
      let hasAuthed = false;

      const cleanup = (): void => {
        ws.removeAllListeners();
        ws.close();
      };

      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('Home Assistant websocket timeout.'));
      }, 10000);

      ws.on('message', data => {
        const text = data.toString();
        let message: any;
        try {
          message = JSON.parse(text);
        } catch {
          return;
        }

        if (message.type === 'auth_required') {
          ws.send(
            JSON.stringify({
              type: 'auth',
              access_token: settings.accessToken,
            })
          );
          return;
        }

        if (message.type === 'auth_invalid') {
          clearTimeout(timeout);
          cleanup();
          reject(new Error('Home Assistant websocket auth failed.'));
          return;
        }

        if (message.type === 'auth_ok' && !hasAuthed) {
          hasAuthed = true;
          ws.send(
            JSON.stringify({
              id: requestId,
              type: commandType,
            })
          );
          return;
        }

        if (message.id === requestId) {
          clearTimeout(timeout);
          cleanup();
          if (message.success) {
            resolve(message.result);
          } else {
            const errorMessage = message.error?.message || 'Home Assistant websocket error.';
            reject(new Error(errorMessage));
          }
        }
      });

      ws.on('error', err => {
        clearTimeout(timeout);
        cleanup();
        reject(err);
      });
    });
  }

  private getCredentialStore(): SmartHomeCredentialStore {
    return new SmartHomeCredentialStore();
  }
}
