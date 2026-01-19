import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import WebSocket from 'ws';

import { SystemSettingsService } from '../../../../system-settings-service';
import { HomeAssistantService } from '../../../../core/home-assistant-service';
import { SmartHomeCredentialStore } from '../../../../core/smart-home-credential-store';
import { PathManager } from '../../../../../utils/path-manager';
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

type HomeAssistantFlowHandler = {
  handler?: string;
  domain?: string;
  name?: string;
};

type SmartHomeProvider = {
  id: string;
  name: string;
  description: string;
  domain?: string;
};

const DEFAULT_BASE_URL = 'http://localhost:8123';

const TOOL_NAME = 'p1_smart_home';

const buildTextResponse = (summary: string, payload: Record<string, unknown>): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: `${summary}\n\n${JSON.stringify(payload, null, 2)}`,
    },
  ],
  _meta: {
    toolName: TOOL_NAME,
    result: payload,
  },
});

const buildErrorResponse = (
  summary: string,
  details?: Record<string, unknown>
): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: details ? `${summary}\n\n${JSON.stringify(details, null, 2)}` : summary,
    },
  ],
  isError: true,
  _meta: {
    toolName: TOOL_NAME,
    error: summary,
    ...(details ? { result: details } : {}),
  },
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
        case 'list_providers':
          return await this.listProviders();
        case 'start_integration':
          return await this.startIntegration(args);
        case 'diagnose_govee':
          return await this.diagnoseGovee();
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
    const existing =
      (await settingsService.getSetting<SmartHomeSettings>('smartHomeSettings')) || {};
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
    deviceEntries.sort((a, b) =>
      (a.name_by_user || a.name || '').localeCompare(b.name_by_user || b.name || '')
    );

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

  private async listProviders(): Promise<CallToolResult> {
    const settings = await this.resolveSettings();
    const baseUrl = settings.baseUrl || DEFAULT_BASE_URL;
    const hasToken = Boolean(settings.accessToken);

    let flowHandlersResult: PromiseSettledResult<any>;
    let descriptionsResult: PromiseSettledResult<any>;

    if (hasToken) {
      [flowHandlersResult, descriptionsResult] = await Promise.allSettled([
        this.requestHomeAssistant('/api/config/config_entries/flow_handlers', 'GET'),
        this.requestHomeAssistantWebsocket('integration/descriptions'),
      ]);
    } else {
      const error = new Error('Home Assistant access token not configured.');
      flowHandlersResult = { status: 'rejected', reason: error };
      descriptionsResult = { status: 'rejected', reason: error };
    }

    const flowHandlers = flowHandlersResult.status === 'fulfilled' ? flowHandlersResult.value : [];
    const integrationDescriptions =
      descriptionsResult.status === 'fulfilled' ? descriptionsResult.value : {};

    const handlerList = Array.isArray(flowHandlers)
      ? (flowHandlers as HomeAssistantFlowHandler[])
      : [];

    const descriptions =
      integrationDescriptions && typeof integrationDescriptions === 'object'
        ? (integrationDescriptions as Record<string, any>)
        : {};

    const providers: SmartHomeProvider[] = [];
    const seenDomains = new Set<string>();

    for (const handler of handlerList) {
      const domain = handler.handler || handler.domain;
      if (!domain || domain === 'homeassistant') {
        continue;
      }
      const description = descriptions[domain]?.description || descriptions[domain]?.name;
      providers.push({
        id: domain,
        name: handler.name || descriptions[domain]?.name || domain,
        description: description ? String(description) : '',
        domain,
      });
      seenDomains.add(domain);
    }

    if (descriptions && typeof descriptions === 'object') {
      for (const [domain, meta] of Object.entries(descriptions)) {
        if (!domain || domain === 'homeassistant' || seenDomains.has(domain)) {
          continue;
        }
        const name = meta?.name || domain;
        const description = meta?.description || meta?.name || '';
        providers.push({
          id: domain,
          name: String(name),
          description: description ? String(description) : '',
          domain,
        });
        seenDomains.add(domain);
      }
    }

    const manifestProviders = this.loadProviderCatalogFromDisk();
    for (const provider of manifestProviders) {
      if (!provider.domain || seenDomains.has(provider.domain)) {
        continue;
      }
      providers.push(provider);
      seenDomains.add(provider.domain);
    }

    if (providers.length === 0) {
      const flowError =
        flowHandlersResult.status === 'rejected'
          ? String(flowHandlersResult.reason || 'flow_handlers failed')
          : 'flow_handlers returned 0 entries';
      const descriptionError =
        descriptionsResult.status === 'rejected'
          ? String(descriptionsResult.reason || 'integration/descriptions failed')
          : 'integration/descriptions returned 0 entries';
      throw new Error(`Home Assistant providers unavailable: ${flowError}; ${descriptionError}`);
    }

    providers.sort((a, b) => a.name.localeCompare(b.name));

    return buildTextResponse('Providers fetched.', {
      action: 'list_providers',
      success: true,
      baseUrl,
      providers,
    });
  }

  private async startIntegration(args: Record<string, any>): Promise<CallToolResult> {
    const providerId = args.providerId ? String(args.providerId).trim() : '';
    if (!providerId) {
      return buildErrorResponse('providerId is required for start_integration.');
    }

    const { baseUrl } = await this.ensureConfig();
    await this.ensureHomeAssistantRunning(baseUrl);

    const flow = await this.requestHomeAssistant('/api/config/config_entries/flow', 'POST', {
      handler: providerId,
    });

    return buildTextResponse('Integration flow started.', {
      action: 'start_integration',
      success: true,
      baseUrl,
      providerId,
      flow,
    });
  }

  private async diagnoseGovee(): Promise<CallToolResult> {
    const { baseUrl } = await this.ensureConfig();
    await this.ensureHomeAssistantRunning(baseUrl);

    const venvPython = path.join(
      PathManager.getUserDataPath(),
      'python-venvs',
      'home-assistant',
      'bin',
      'python3'
    );

    if (!fs.existsSync(venvPython)) {
      return buildErrorResponse('Home Assistant Python environment not found.', {
        action: 'diagnose_govee',
        success: false,
        baseUrl,
        error: 'venv_missing',
      });
    }

    const script = `
import asyncio
import json
import os
import socket
import sys
import time

from govee_local_api.controller import GoveeController

TARGET_PREFIXES = ("Govee", "GVH5", "B5178")
TARGET_UUIDS = {
    "0000ec88-0000-1000-8000-00805f9b34fb",
    "00008451-0000-1000-8000-00805f9b34fb",
    "00008351-0000-1000-8000-00805f9b34fb",
    "00008551-0000-1000-8000-00805f9b34fb",
    "00008151-0000-1000-8000-00805f9b34fb",
    "00008251-0000-1000-8000-00805f9b34fb",
    "00001801-0000-1000-8000-00805f9b34fb",
}
TARGET_MFG_IDS = {1, 6966, 63391, 26589, 57391, 18994, 818, 53579, 43682, 59970, 63585, 14474, 10032, 19506}

async def scan_ble():
    from bleak import BleakScanner
    matches = []
    named = []

    def callback(device, adv):
        name = adv.local_name or device.name or ""
        uuids = set(adv.service_uuids or [])
        mfg = set((adv.manufacturer_data or {}).keys())
        match_name = any(name.startswith(prefix) for prefix in TARGET_PREFIXES)
        match_uuid = bool(uuids & TARGET_UUIDS)
        match_mfg = bool(mfg & TARGET_MFG_IDS)
        if name:
            named.append({
                "name": name,
                "address": device.address,
                "service_uuids": list(uuids),
                "manufacturer_ids": list(mfg),
            })
        if match_name or match_uuid or match_mfg:
            matches.append({
                "name": name,
                "address": device.address,
                "service_uuids": list(uuids),
                "manufacturer_ids": list(mfg),
            })

    scanner = BleakScanner(detection_callback=callback)
    await scanner.start()
    try:
        await asyncio.sleep(8.0)
    finally:
        await scanner.stop()
        # CoreBluetooth creates dispatch queue threads that need time to drain.
        # Without sufficient delay, pthread_exit crashes on macOS.
        await asyncio.sleep(1.0)

    return {
        "matches": matches,
        "named_devices": named[:20],
    }

def _get_local_ip():
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        local_ip = sock.getsockname()[0]
        sock.close()
        return local_ip
    except Exception:
        return None

def _build_broadcast_targets(local_ip):
    targets = {
        ("239.255.255.250", 4001),
        ("255.255.255.255", 4001),
    }
    if local_ip and local_ip not in ("0.0.0.0", "127.0.0.1") and "." in local_ip:
        parts = local_ip.split(".")
        if len(parts) == 4:
            subnet_broadcast = ".".join(parts[:3] + ["255"])
            targets.add((subnet_broadcast, 4001))
    return sorted(targets)

def _raw_udp_scan(local_ip, duration=6.0):
    from govee_local_api.message import ScanMessage

    scan = bytes(ScanMessage())
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)

    bind_ip = local_ip or ""
    try:
        sock.bind((bind_ip, 4002))
        bound_port = 4002
    except Exception:
        sock.bind((bind_ip, 0))
        bound_port = sock.getsockname()[1]

    sock.settimeout(0.25)
    targets = _build_broadcast_targets(local_ip)
    for target in targets:
        try:
            sock.sendto(scan, target)
        except Exception:
            pass

    responses = []
    start = time.monotonic()
    while (time.monotonic() - start) < duration:
        try:
            data, addr = sock.recvfrom(4096)
            responses.append({
                "addr": addr[0],
                "port": addr[1],
                "payload_prefix": data[:120].decode("utf-8", errors="ignore"),
            })
        except socket.timeout:
            pass
        except Exception:
            break
    sock.close()
    return {
        "bound_port": bound_port,
        "targets": targets,
        "responses": responses,
    }

async def scan_lan():
    local_ip = _get_local_ip()
    controller = GoveeController(discovery_enabled=True, update_enabled=False, listening_address=local_ip or "0.0.0.0")
    try:
        await controller.start()
    except Exception as exc:
        return {"error": str(exc), "local_ip": local_ip}

    await asyncio.sleep(6.0)
    devices = []
    for device in controller.devices:
        devices.append({
            "ip": getattr(device, "ip", None),
            "sku": getattr(device, "sku", None),
            "fingerprint": getattr(device, "fingerprint", None),
        })
    controller.cleanup()
    return {
        "devices": devices,
        "local_ip": local_ip,
        "broadcast_targets": _build_broadcast_targets(local_ip),
        "raw_udp_scan": _raw_udp_scan(local_ip),
    }

async def main():
    try:
        if os.environ.get("AGLIT_SMARTHOME_ENABLE_BLE", "0") == "1":
            ble = await scan_ble()
        else:
            ble = {"skipped": True}
    except Exception as exc:
        ble = {"error": str(exc)}

    try:
        lan = await scan_lan()
    except Exception as exc:
        lan = {"error": str(exc)}

    payload = {
        "ble": ble,
        "lan": lan,
    }
    print(json.dumps(payload))
    sys.stdout.flush()
    # Give CoreBluetooth dispatch queue threads time to exit cleanly.
    # Without this, pthread_exit crashes on macOS.
    import time
    time.sleep(0.5)
    os._exit(0)

try:
    asyncio.run(main())
except Exception as exc:
    print(json.dumps({"error": str(exc)}))
    sys.stdout.flush()
    os._exit(1)
`;

    const result = spawnSync(venvPython, ['-c', script], {
      encoding: 'utf8',
      timeout: 40000,
    });

    if (result.status !== 0) {
      const stderr = (result.stderr || '').trim();
      const stdout = (result.stdout || '').trim();
      return buildErrorResponse('Govee diagnostics failed.', {
        action: 'diagnose_govee',
        success: false,
        baseUrl,
        error: stderr || stdout || result.error?.message || 'unknown_error',
        details: {
          status: result.status,
          signal: result.signal,
          errorMessage: result.error?.message,
          stderr: stderr ? stderr.slice(0, 2000) : undefined,
          stdout: stdout ? stdout.slice(0, 2000) : undefined,
        },
      });
    }

    const stdout = (result.stdout || '').trim();
    const lastLine = stdout.split(/\r?\n/).filter(Boolean).pop() || '';
    let payload: Record<string, unknown> | null = null;
    try {
      payload = JSON.parse(lastLine);
    } catch {
      return buildErrorResponse('Govee diagnostics returned invalid JSON.', {
        action: 'diagnose_govee',
        success: false,
        baseUrl,
        raw: stdout,
      });
    }

    return buildTextResponse('Govee diagnostics completed.', {
      action: 'diagnose_govee',
      success: true,
      baseUrl,
      diagnostics: payload,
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

  private extractCapabilities(
    domain: string,
    attributes: Record<string, unknown>
  ): Record<string, unknown> {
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

  private buildRecommendedServices(
    entities: Array<Record<string, unknown>>
  ): Array<Record<string, unknown>> {
    const domains = new Set(
      entities
        .map(entity => (typeof entity.domain === 'string' ? entity.domain : ''))
        .filter(Boolean)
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

  private loadProviderCatalogFromDisk(): SmartHomeProvider[] {
    const componentsDir = this.findHomeAssistantComponentsDir();
    if (!componentsDir) {
      return [];
    }

    const providers: SmartHomeProvider[] = [];
    const entries = fs.readdirSync(componentsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const manifestPath = path.join(componentsDir, entry.name, 'manifest.json');
      if (!fs.existsSync(manifestPath)) {
        continue;
      }
      try {
        const raw = fs.readFileSync(manifestPath, 'utf8');
        const manifest = JSON.parse(raw) as Record<string, unknown>;
        const domain = String(manifest.domain || entry.name);
        if (!domain || domain === 'homeassistant') {
          continue;
        }
        const name = String(manifest.name || domain);
        const description = String(manifest.description || manifest.documentation || '');
        providers.push({ id: domain, name, description, domain });
      } catch {
        // Skip malformed manifest.
      }
    }

    return providers;
  }

  private findHomeAssistantComponentsDir(): string | null {
    const venvDir = path.join(
      PathManager.getAppInstallationPath(),
      'python-venvs',
      'home-assistant'
    );
    const libDir = path.join(venvDir, 'lib');
    if (!fs.existsSync(libDir)) {
      return null;
    }
    const pythonDirs = fs
      .readdirSync(libDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name.startsWith('python'))
      .map(entry => entry.name);

    for (const pythonDir of pythonDirs) {
      const candidate = path.join(
        libDir,
        pythonDir,
        'site-packages',
        'homeassistant',
        'components'
      );
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private async ensureConfig(): Promise<SmartHomeSettings> {
    let settings = await this.resolveSettings();
    if (!settings.accessToken) {
      await this.getHomeAssistantService().ensureAccessToken();
      settings = await this.resolveSettings();
    }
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
    await this.withTimeout(
      this.getHomeAssistantService().ensureRunning(baseUrl),
      20000,
      'Home Assistant startup timed out.'
    );
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    message: string
  ): Promise<T> {
    let timeoutId: NodeJS.Timeout | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
    });

    try {
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }
  }

  private async requestHomeAssistant(
    path: string,
    method: 'GET' | 'POST',
    body?: Record<string, unknown>,
    authRequired = true,
    allowRetry = true,
    timeoutMs = 12000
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

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error('Home Assistant request timed out.');
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      if (authRequired && response.status === 401 && allowRetry) {
        await this.getCredentialStore().clearToken();
        await this.getHomeAssistantService().ensureAccessToken();
        return this.requestHomeAssistant(path, method, body, authRequired, false);
      }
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

  private async requestHomeAssistantWebsocket(
    commandType: string,
    allowRetry = true
  ): Promise<any> {
    const settings = await this.ensureConfig();
    const baseUrl = this.normalizeBaseUrl(settings.baseUrl || DEFAULT_BASE_URL);
    const wsUrl = baseUrl.replace(/^http/i, 'ws') + '/api/websocket';

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const requestId = 1;
      let hasAuthed = false;
      let settled = false;

      const cleanup = (): void => {
        ws.removeAllListeners();
        ws.close();
      };

      const settleReject = (error: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        reject(error);
      };

      const settleResolve = (payload: any): void => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(payload);
      };

      const timeout = setTimeout(() => {
        cleanup();
        settleReject(new Error('Home Assistant websocket timeout.'));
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
          if (allowRetry) {
            this.getCredentialStore()
              .clearToken()
              .then(() => this.getHomeAssistantService().ensureAccessToken())
              .then(() => this.requestHomeAssistantWebsocket(commandType, false))
              .then(result => settleResolve(result))
              .catch(error =>
                settleReject(error instanceof Error ? error : new Error(String(error)))
              );
          } else {
            settleReject(new Error('Home Assistant websocket auth failed.'));
          }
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
            settleResolve(message.result);
          } else {
            const errorMessage = message.error?.message || 'Home Assistant websocket error.';
            settleReject(new Error(errorMessage));
          }
        }
      });

      ws.on('error', err => {
        clearTimeout(timeout);
        cleanup();
        settleReject(err);
      });
    });
  }

  private getCredentialStore(): SmartHomeCredentialStore {
    return new SmartHomeCredentialStore();
  }
}
