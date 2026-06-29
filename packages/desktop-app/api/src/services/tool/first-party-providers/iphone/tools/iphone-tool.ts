import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

type BridgeDevice = {
  udid?: string;
  name?: string | null;
  productType?: string | null;
  productVersion?: string | null;
  [key: string]: unknown;
};

type BridgePayload = {
  ok?: boolean;
  success?: boolean;
  error?: string;
  devices?: BridgeDevice[];
  pngBase64?: string;
  outputPath?: string;
  [key: string]: unknown;
};

const DEFAULT_BRIDGE_URL = 'http://192.168.64.1:51873';
const DEFAULT_STREAM_FPS = 2;
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const STATUS_REQUEST_TIMEOUT_MS = 10000;

const normalizeBridgeUrl = (value: unknown): string =>
  (typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL || DEFAULT_BRIDGE_URL
  ).replace(/\/$/, '');

const getBridgeToken = (): string => process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '';

const normalizeAction = (value: unknown): string => {
  const action = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return action;
};

export class IphoneTool extends BaseTool {
  get id(): string {
    return 'p1_iphone';
  }

  get categories(): string[] {
    return ['Device', 'Mobile', 'iPhone'];
  }

  async execute(args: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    const action = normalizeAction(args.action);
    if (!action) {
      return this.createErrorResult('Missing iPhone action.');
    }

    const bridgeUrl = normalizeBridgeUrl(args.bridgeUrl);
    try {
      const result = await this.executeAction(action, args, bridgeUrl);
      const success = result.ok !== false && result.success !== false && !result.error;
      const payload = {
        action,
        success,
        bridgeUrl,
        ...result,
      };

      return success
        ? this.createSuccessResult(payload, this.successMessage(action, payload))
        : this.createErrorResult(payload.error || `iPhone ${action} failed`, { result: payload });
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error : String(error));
    }
  }

  private async executeAction(
    action: string,
    args: Record<string, any>,
    bridgeUrl: string
  ): Promise<BridgePayload> {
    if (action === 'status') {
      return await this.request(bridgeUrl, 'GET', '/status', undefined, {
        timeoutMs: STATUS_REQUEST_TIMEOUT_MS,
      });
    }

    if (action === 'list') {
      return await this.request(bridgeUrl, 'GET', '/devices', undefined, {
        timeoutMs: STATUS_REQUEST_TIMEOUT_MS,
      });
    }

    if (action === 'stream') {
      const udid = await this.resolveUdid(bridgeUrl, args.udid);
      const fps =
        typeof args.fps === 'number' && Number.isFinite(args.fps) && args.fps > 0
          ? Math.min(8, Math.max(0.25, args.fps))
          : DEFAULT_STREAM_FPS;
      const streamUrl = `${bridgeUrl}/stream.mjpeg?udid=${encodeURIComponent(udid)}&fps=${encodeURIComponent(String(fps))}`;
      const controlUrl = `${bridgeUrl}/control?udid=${encodeURIComponent(udid)}&fps=${encodeURIComponent(String(fps))}`;
      return {
        ok: true,
        streamType: 'mjpeg',
        streamUrl,
        controlUrl,
        device: await this.findDevice(bridgeUrl, udid),
        note: 'MJPEG fallback stream plus a browser-friendly control page from the host iOS bridge.',
      };
    }

    if (action === 'screenshot') {
      const udid = await this.resolveUdid(bridgeUrl, args.udid);
      const payload = await this.request(bridgeUrl, 'POST', '/screenshot', { udid });
      if (payload.ok && payload.pngBase64 && typeof args.outputPath === 'string' && args.outputPath) {
        fs.writeFileSync(args.outputPath, Buffer.from(payload.pngBase64, 'base64'));
        delete payload.pngBase64;
        payload.outputPath = args.outputPath;
      }
      return payload;
    }

    if (action === 'install') {
      const udid = await this.resolveUdid(bridgeUrl, args.udid);
      const appPath = this.requiredString(args.appPath, 'appPath');
      if (args.local === true) {
        return await this.uploadLocalApp(bridgeUrl, udid, appPath);
      }
      return await this.request(bridgeUrl, 'POST', '/install', { udid, appPath });
    }

    if (action === 'launch') {
      const udid = await this.resolveUdid(bridgeUrl, args.udid);
      return await this.request(bridgeUrl, 'POST', '/launch', {
        udid,
        bundleId: this.requiredString(args.bundleId, 'bundleId'),
      });
    }

    if (
      action === 'lock' ||
      action === 'wake' ||
      action === 'unlock' ||
      action === 'tap' ||
      action === 'type' ||
      action === 'swipe' ||
      action === 'press'
    ) {
      const udid = await this.resolveUdid(bridgeUrl, args.udid);
      return await this.request(bridgeUrl, 'POST', '/mobile-action', {
        ...args,
        action,
        udid,
      });
    }

    throw new Error(`Unsupported iPhone action: ${action}`);
  }

  private async resolveUdid(bridgeUrl: string, requestedUdid: unknown): Promise<string> {
    const devices = await this.listDevices(bridgeUrl);

    if (typeof requestedUdid === 'string' && requestedUdid.trim().length > 0) {
      const udid = requestedUdid.trim();
      const matchedDevice = devices.find(device => device.udid === udid);
      if (!matchedDevice) {
        throw new Error(
          `Requested iPhone ${udid} is not connected or available from the host bridge.`
        );
      }
      return udid;
    }

    const udid = devices.find(device => typeof device.udid === 'string')?.udid;
    if (!udid) {
      throw new Error('No connected iPhone was returned by the host bridge.');
    }
    return udid;
  }

  private async listDevices(bridgeUrl: string): Promise<BridgeDevice[]> {
    const status = await this.request(bridgeUrl, 'GET', '/devices');
    return Array.isArray(status.devices) ? status.devices : [];
  }

  private async findDevice(bridgeUrl: string, udid: string): Promise<BridgeDevice | undefined> {
    const status = await this.request(bridgeUrl, 'GET', '/devices');
    return status.devices?.find(device => device.udid === udid);
  }

  private async request(
    bridgeUrl: string,
    method: 'GET' | 'POST',
    pathname: string,
    body?: Record<string, unknown>,
    options: { timeoutMs?: number } = {}
  ): Promise<BridgePayload> {
    const token = getBridgeToken();
    const timeoutMs =
      typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
        ? Math.max(1000, options.timeoutMs)
        : DEFAULT_REQUEST_TIMEOUT_MS;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${bridgeUrl}${pathname}`, {
        method,
        headers: {
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Host iOS bridge ${method} ${pathname} timed out after ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    const text = await response.text();
    let payload: BridgePayload;
    try {
      payload = JSON.parse(text) as BridgePayload;
    } catch {
      payload = { ok: false, error: text };
    }
    if (!response.ok) {
      throw new Error(payload.error || `Host iOS bridge returned HTTP ${response.status}`);
    }
    return payload;
  }

  private async uploadLocalApp(
    bridgeUrl: string,
    udid: string,
    appPath: string
  ): Promise<BridgePayload> {
    const stat = fs.statSync(appPath);
    if (!stat.isDirectory() || !appPath.endsWith('.app')) {
      throw new Error(`Expected a local .app directory, got ${appPath}`);
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ios-app-'));
    const archivePath = path.join(tempDir, 'app.tgz');
    const bundleName = path.basename(appPath);
    const tarResult = spawnSync('/usr/bin/tar', [
      '-czf',
      archivePath,
      '-C',
      path.dirname(appPath),
      bundleName,
    ]);
    if (tarResult.status !== 0) {
      throw new Error(`Failed to archive ${appPath}`);
    }

    const token = getBridgeToken();
    const response = await fetch(
      `${bridgeUrl}/install-archive?udid=${encodeURIComponent(udid)}&bundleName=${encodeURIComponent(bundleName)}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/gzip',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: fs.readFileSync(archivePath),
      }
    );
    const text = await response.text();
    let payload: BridgePayload;
    try {
      payload = JSON.parse(text) as BridgePayload;
    } catch {
      payload = { ok: false, error: text };
    }
    if (!response.ok) {
      throw new Error(payload.error || `Host iOS bridge returned HTTP ${response.status}`);
    }
    return payload;
  }

  private requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`${field} is required`);
    }
    return value.trim();
  }

  private successMessage(action: string, payload: Record<string, unknown>): string {
    if (action === 'stream') {
      return `iPhone stream ready: ${payload.streamUrl}`;
    }
    if (action === 'screenshot') {
      return `iPhone screenshot captured${payload.outputPath ? ` at ${payload.outputPath}` : ''}.`;
    }
    if (action === 'list') {
      const count = Array.isArray(payload.devices) ? payload.devices.length : 0;
      return `iPhone list completed. ${count} device${count === 1 ? '' : 's'} available.`;
    }
    return `iPhone ${action} completed.`;
  }
}
