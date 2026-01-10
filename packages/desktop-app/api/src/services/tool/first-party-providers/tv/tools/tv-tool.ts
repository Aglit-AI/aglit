import { CallToolResult } from '@aglit-ai/types';
import { execFile } from 'child_process';
import dgram from 'dgram';
import fs from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

import { ToolExecutionContext } from '../../../tool-provider-types';

const execFileAsync = promisify(execFile);
const DEFAULT_ADB_PORT = 5555;

type AdbDevice = {
  id: string;
  status: string;
  model?: string;
  product?: string;
  device?: string;
  transportId?: string;
};

type RokuDevice = {
  id: string;
  status: string;
  ip?: string;
  port?: number;
  name?: string;
  model?: string;
};

type TvScriptStep = {
  type: 'shell' | 'keyevent' | 'text' | 'wait';
  value?: string;
  waitMs?: number;
};

type AdbResult = {
  stdout: string;
  stderr: string;
};

const TOOL_NAME = 'p1_tv';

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

const buildErrorResponse = (summary: string, details?: Record<string, unknown>): CallToolResult => ({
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

const parseAdbDevices = (output: string, includeOffline: boolean): AdbDevice[] => {
  const lines = output
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  const devices: AdbDevice[] = [];
  for (const line of lines) {
    if (line.startsWith('List of devices attached')) {
      continue;
    }
    const parts = line.split(/\s+/g);
    const id = parts[0];
    const status = parts[1];
    if (!id || !status) {
      continue;
    }
    if (!includeOffline && status !== 'device') {
      continue;
    }

    const extra: Record<string, string> = {};
    for (const part of parts.slice(2)) {
      const [key, value] = part.split(':');
      if (key && value) {
        extra[key] = value;
      }
    }

    devices.push({
      id,
      status,
      model: extra.model,
      product: extra.product,
      device: extra.device,
      transportId: extra.transport_id,
    });
  }
  return devices;
};

const escapeAdbText = (value: string): string => {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/'/g, "\\'")
    .replace(/ /g, '%s')
    .replace(/&/g, '\\&')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/\|/g, '\\|')
    .replace(/</g, '\\<')
    .replace(/>/g, '\\>')
    .replace(/;/g, '\\;')
    .replace(/\*/g, '\\*')
    .replace(/\?/g, '\\?')
    .replace(/~/g, '\\~')
    .replace(/\$/g, '\\$')
    .replace(/#/g, '\\#')
    .replace(/!/g, '\\!');
};

export class TvTool {
  get id(): string {
    return 'p1_tv';
  }

  get name(): string {
    return 'p1_tv';
  }

  get displayName(): string {
    return 'TV Control';
  }

  get description(): string {
    return 'Control Android TV (ADB) and Roku (ECP) devices. UI dumps, shell, connect, and pair are Android-only.';
  }

  get categories(): string[] {
    return ['TV', 'Automation'];
  }

  get providerId(): string {
    return 'tv';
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
        case 'list_devices':
          return await this.listDevices(!!args.includeOffline);
        case 'list_tvs':
          return await this.listTvs({
            includeOffline: !!args.includeOffline,
            includePackages: !!args.includePackages,
            includeSystemPackages: !!args.includeSystemPackages,
          });
        case 'connect':
          return await this.connectDevice(args);
        case 'pair':
          return await this.pairDevice(args);
        case 'launch_app':
          return await this.launchApp(args);
        case 'keyevent':
          return await this.sendKeyEvent(args);
        case 'type_text':
          return await this.typeText(args);
        case 'shell':
          return await this.runShell(args);
        case 'uidump':
          return await this.captureUiDump(args);
        case 'run_script':
          return await this.runScript(args);
        default:
          return buildErrorResponse(`Unknown action: ${action}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return buildErrorResponse(`TV tool failed: ${message}`);
    }
  }

  private async runAdb(
    args: string[],
    options: { timeoutMs?: number } = {}
  ): Promise<AdbResult> {
    try {
      const result = await execFileAsync('adb', args, {
        timeout: options.timeoutMs ?? 15000,
      });
      return {
        stdout: (result.stdout ?? '').trim(),
        stderr: (result.stderr ?? '').trim(),
      };
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        throw new Error('adb not found. Install Android platform tools and ensure adb is in PATH.');
      }
      const stderr = error?.stderr ? String(error.stderr).trim() : '';
      const stdout = error?.stdout ? String(error.stdout).trim() : '';
      const details = [stderr, stdout, error?.message].filter(Boolean).join(' | ');
      throw new Error(details || 'adb command failed');
    }
  }

  private async resolveDeviceId(inputId?: string): Promise<string> {
    if (inputId) {
      return inputId;
    }
    const envId = process.env.AGLIT_TV_DEVICE;
    if (envId) {
      return envId;
    }

    let adbDevices: AdbDevice[] = [];
    try {
      const result = await this.runAdb(['devices', '-l']);
      adbDevices = parseAdbDevices(result.stdout, false);
    } catch {
      adbDevices = [];
    }

    if (adbDevices.length === 1) {
      return adbDevices[0].id;
    }

    const rokuDevices = await this.discoverRokuDevices();
    if (adbDevices.length === 0 && rokuDevices.length === 1) {
      return rokuDevices[0].id;
    }

    if (adbDevices.length === 0 && rokuDevices.length === 0) {
      throw new Error('No connected TV devices found. Connect a TV or run action=connect.');
    }

    throw new Error('Multiple devices found. Provide deviceId or set AGLIT_TV_DEVICE.');
  }

  private async listDevices(includeOffline: boolean): Promise<CallToolResult> {
    let devices: AdbDevice[] = [];
    let adbMessage: string | undefined;
    try {
      const result = await this.runAdb(['devices', '-l']);
      devices = parseAdbDevices(result.stdout, includeOffline);
      adbMessage = result.stderr || undefined;
    } catch (error) {
      adbMessage = error instanceof Error ? error.message : String(error);
    }

    const rokuDevices = await this.discoverRokuDevices();
    const unifiedDevices = [
      ...devices.map(device => {
        const parsed = this.parseIpPort(device.id);
        return {
          ...device,
          platform: 'androidtv',
          ...(parsed ? { ip: parsed.ip, port: parsed.port } : {}),
        };
      }),
      ...rokuDevices.map(device => ({
        ...device,
        platform: 'roku',
      })),
    ];

    return buildTextResponse(
      `Found ${unifiedDevices.length} device(s).`,
      {
        action: 'list_devices',
        success: true,
        devices: unifiedDevices,
        message: adbMessage,
      }
    );
  }

  private async listTvs(options: {
    includeOffline: boolean;
    includePackages: boolean;
    includeSystemPackages: boolean;
  }): Promise<CallToolResult> {
    let devices: AdbDevice[] = [];
    let adbMessage: string | undefined;
    try {
      const result = await this.runAdb(['devices', '-l']);
      devices = parseAdbDevices(result.stdout, options.includeOffline);
      adbMessage = result.stderr || undefined;
    } catch (error) {
      adbMessage = error instanceof Error ? error.message : String(error);
    }

    const tvs: Array<Record<string, unknown>> = [];
    for (const device of devices) {
      const adbEnabled = device.status === 'device';
      let appsInstalled: string[] | undefined;
      let hasCrunchyroll: boolean | undefined;
      const parsed = this.parseIpPort(device.id);

      if (adbEnabled && options.includePackages) {
        const packageArgs = options.includeSystemPackages ? 'pm list packages' : 'pm list packages -3';
        const packageResult = await this.runAdb([
          '-s',
          device.id,
          'shell',
          'sh',
          '-c',
          packageArgs,
        ]);
        appsInstalled = packageResult.stdout
          .split(/\r?\n/)
          .map(line => line.trim())
          .filter(Boolean)
          .map(line => line.replace(/^package:/, ''));
        hasCrunchyroll = appsInstalled.includes('com.crunchyroll.crunchyroid');
        if (appsInstalled.length > 0) {
          const detailed = appsInstalled.map(app => ({ id: app, name: app }));
          tvs.push({
            ...device,
            platform: 'androidtv',
            adbEnabled,
            ...(parsed ? { ip: parsed.ip, port: parsed.port } : {}),
            appsInstalled,
            appsDetailed: detailed,
            ...(hasCrunchyroll !== undefined ? { hasCrunchyroll } : {}),
          });
          continue;
        }
      }

      tvs.push({
        ...device,
        platform: 'androidtv',
        adbEnabled,
        ...(parsed ? { ip: parsed.ip, port: parsed.port } : {}),
        ...(appsInstalled ? { appsInstalled } : {}),
        ...(hasCrunchyroll !== undefined ? { hasCrunchyroll } : {}),
      });
    }

    const rokuDevices = await this.discoverRokuDevices();
    for (const device of rokuDevices) {
      let appsInstalled: string[] | undefined;
      let appsDetailed: Array<{ id: string; name: string }> | undefined;
      let hasCrunchyroll: boolean | undefined;

      if (options.includePackages && device.ip && device.port) {
        try {
          const apps = await this.fetchRokuApps(device.ip, device.port);
          appsDetailed = apps;
          appsInstalled = apps.map(app => app.id);
          hasCrunchyroll = appsInstalled.includes('2595');
        } catch {
          // Ignore Roku app fetch failures.
        }
      }

      tvs.push({
        ...device,
        platform: 'roku',
        adbEnabled: false,
        ...(appsInstalled ? { appsInstalled } : {}),
        ...(appsDetailed ? { appsDetailed } : {}),
        ...(hasCrunchyroll !== undefined ? { hasCrunchyroll } : {}),
      });
    }

    return buildTextResponse(`Found ${tvs.length} TV(s).`, {
      action: 'list_tvs',
      success: true,
      tvs,
      message: adbMessage,
    });
  }

  private async connectDevice(args: Record<string, any>): Promise<CallToolResult> {
    const target = this.buildTarget(args);
    const result = await this.runAdb(['connect', target], { timeoutMs: 20000 });
    const payload = {
      action: 'connect',
      success: true,
      target,
      output: result.stdout || result.stderr,
    };
    return buildTextResponse(`ADB connect issued for ${target}.`, payload);
  }

  private async pairDevice(args: Record<string, any>): Promise<CallToolResult> {
    const target = this.buildTarget(args);
    const pairingCode = args.pairingCode ? String(args.pairingCode).trim() : '';
    if (!pairingCode) {
      return buildErrorResponse('pairingCode is required for pair.');
    }

    const result = await this.runAdb(['pair', target, pairingCode], { timeoutMs: 20000 });
    const payload = {
      action: 'pair',
      success: true,
      target,
      output: result.stdout || result.stderr,
    };
    return buildTextResponse(`ADB pairing issued for ${target}.`, payload);
  }

  private async launchApp(args: Record<string, any>): Promise<CallToolResult> {
    const deviceId = await this.resolveDeviceId(args.deviceId);
    const packageName = (args.packageName as string | undefined) || (args.appId as string | undefined);
    const activity = args.activity as string | undefined;
    const params = args.params as Record<string, unknown> | undefined;

    if (!packageName) {
      return buildErrorResponse('packageName or appId is required for launch_app.');
    }

    if (this.isRokuDeviceId(deviceId)) {
      const target = this.parseRokuDeviceId(deviceId);
      const query = params
        ? `?${new URLSearchParams(
            Object.entries(params).map(([key, value]) => [key, String(value)])
          ).toString()}`
        : '';
      const response = await this.httpPost(
        `${target.baseUrl}/launch/${encodeURIComponent(packageName)}${query}`
      );
      const payload = {
        action: 'launch_app',
        success: true,
        deviceId,
        packageName,
        activity,
        params,
        message: response,
      };
      return buildTextResponse(`Launch request sent to Roku channel ${packageName}.`, payload);
    }

    const adbArgs = ['-s', deviceId, 'shell'];
    if (activity) {
      adbArgs.push('am', 'start', '-n', `${packageName}/${activity}`);
    } else {
      adbArgs.push('monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1');
    }

    const result = await this.runAdb(adbArgs, { timeoutMs: 20000 });
    const payload = {
      action: 'launch_app',
      success: true,
      deviceId,
      packageName,
      activity,
      message: result.stderr || result.stdout,
    };
    return buildTextResponse(`Launch request sent to ${packageName}.`, payload);
  }

  private async sendKeyEvent(args: Record<string, any>): Promise<CallToolResult> {
    const deviceId = await this.resolveDeviceId(args.deviceId);
    const rawKeycode = args.keycode;
    if (rawKeycode === undefined || rawKeycode === null || rawKeycode === '') {
      return buildErrorResponse('keycode is required for keyevent.');
    }

    if (this.isRokuDeviceId(deviceId)) {
      const target = this.parseRokuDeviceId(deviceId);
      const keyName = this.normalizeRokuKey(rawKeycode);
      const response = await this.httpPost(`${target.baseUrl}/keypress/${encodeURIComponent(keyName)}`);
      return buildTextResponse(`Roku key event sent: ${keyName}.`, {
        action: 'keyevent',
        success: true,
        deviceId,
        keycode: String(rawKeycode),
        message: response,
      });
    }

    const keycode = this.normalizeKeycode(rawKeycode);
    const result = await this.runAdb(['-s', deviceId, 'shell', 'input', 'keyevent', keycode]);

    return buildTextResponse(`Key event sent: ${keycode}.`, {
      action: 'keyevent',
      success: true,
      deviceId,
      keycode,
      message: result.stderr || result.stdout,
    });
  }

  private async typeText(args: Record<string, any>): Promise<CallToolResult> {
    const deviceId = await this.resolveDeviceId(args.deviceId);
    const text = args.text as string | undefined;
    if (!text) {
      return buildErrorResponse('text is required for type_text.');
    }

    if (this.isRokuDeviceId(deviceId)) {
      const target = this.parseRokuDeviceId(deviceId);
      const response = await this.httpPost(`${target.baseUrl}/keypress/Lit_${encodeURIComponent(text)}`);
      return buildTextResponse('Roku text input sent.', {
        action: 'type_text',
        success: true,
        deviceId,
        text,
        message: response,
      });
    }

    const escaped = escapeAdbText(text);
    const result = await this.runAdb(['-s', deviceId, 'shell', 'input', 'text', escaped]);

    return buildTextResponse('Text input sent.', {
      action: 'type_text',
      success: true,
      deviceId,
      text,
      message: result.stderr || result.stdout,
    });
  }

  private async runShell(args: Record<string, any>): Promise<CallToolResult> {
    const deviceId = await this.resolveDeviceId(args.deviceId);
    if (this.isRokuDeviceId(deviceId)) {
      return buildErrorResponse('shell is only supported for Android TV devices.');
    }
    const command = args.command as string | undefined;
    if (!command) {
      return buildErrorResponse('command is required for shell.');
    }

    const result = await this.runAdb(['-s', deviceId, 'shell', 'sh', '-c', command], {
      timeoutMs: 20000,
    });

    return buildTextResponse('Shell command executed.', {
      action: 'shell',
      success: true,
      deviceId,
      command,
      stdout: result.stdout,
      stderr: result.stderr,
    });
  }

  private async captureUiDump(args: Record<string, any>): Promise<CallToolResult> {
    const deviceId = await this.resolveDeviceId(args.deviceId);
    if (this.isRokuDeviceId(deviceId)) {
      return buildErrorResponse('uidump is only supported for Android TV devices.');
    }
    const remotePath = '/sdcard/uidump.xml';

    let dumpResult: AdbResult | null = null;
    try {
      dumpResult = await this.runAdb([
        '-s',
        deviceId,
        'shell',
        'uiautomator',
        'dump',
        remotePath,
      ], { timeoutMs: 20000 });
    } catch (error) {
      // Some devices report idle state errors but still produce a file.
      dumpResult = { stdout: '', stderr: error instanceof Error ? error.message : String(error) };
    }

    const localPath = path.join(
      os.tmpdir(),
      `aglit-tv-uidump-${Date.now().toString(36)}.xml`
    );
    await this.runAdb(['-s', deviceId, 'pull', remotePath, localPath], { timeoutMs: 20000 });

    const xml = fs.readFileSync(localPath, 'utf-8');
    return buildTextResponse('UI dump captured.', {
      action: 'uidump',
      success: true,
      deviceId,
      xml,
      localPath,
      stderr: dumpResult?.stderr || undefined,
    });
  }

  private async runScript(args: Record<string, any>): Promise<CallToolResult> {
    const deviceId = await this.resolveDeviceId(args.deviceId);
    const steps = Array.isArray(args.steps) ? (args.steps as TvScriptStep[]) : [];
    if (!steps.length) {
      return buildErrorResponse('steps are required for run_script.');
    }

    const results: Array<Record<string, unknown>> = [];
    const isRoku = this.isRokuDeviceId(deviceId);
    for (const step of steps) {
      const type = step.type;
      const value = step.value ?? '';
      const waitMs = typeof step.waitMs === 'number' ? step.waitMs : 0;

      if (type === 'wait') {
        const delayMs = value ? Number(value) : waitMs;
        if (Number.isFinite(delayMs) && delayMs > 0) {
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
        results.push({ type, value, success: true });
        continue;
      }

      try {
        if (type === 'shell') {
          if (isRoku) {
            results.push({ type, value, success: false, error: 'Shell steps are Android-only.' });
          } else {
            const res = await this.runAdb(
              ['-s', deviceId, 'shell', 'sh', '-c', value],
              { timeoutMs: 20000 }
            );
            results.push({ type, value, success: true, stdout: res.stdout, stderr: res.stderr });
          }
        } else if (type === 'keyevent') {
          if (isRoku) {
            const target = this.parseRokuDeviceId(deviceId);
            const keyName = this.normalizeRokuKey(value);
            const res = await this.httpPost(`${target.baseUrl}/keypress/${encodeURIComponent(keyName)}`);
            results.push({ type, value: keyName, success: true, stdout: res });
          } else {
            const keycode = this.normalizeKeycode(value);
            const res = await this.runAdb(['-s', deviceId, 'shell', 'input', 'keyevent', keycode]);
            results.push({ type, value: keycode, success: true, stdout: res.stdout, stderr: res.stderr });
          }
        } else if (type === 'text') {
          if (isRoku) {
            const target = this.parseRokuDeviceId(deviceId);
            const res = await this.httpPost(`${target.baseUrl}/keypress/Lit_${encodeURIComponent(value)}`);
            results.push({ type, value, success: true, stdout: res });
          } else {
            const escaped = escapeAdbText(value);
            const res = await this.runAdb(['-s', deviceId, 'shell', 'input', 'text', escaped]);
            results.push({ type, value, success: true, stdout: res.stdout, stderr: res.stderr });
          }
        } else {
          results.push({ type, value, success: false, error: 'Unknown script step type' });
        }
      } catch (error) {
        results.push({
          type,
          value,
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      if (waitMs > 0) {
        await new Promise(resolve => setTimeout(resolve, waitMs));
      }
    }

    return buildTextResponse('Script executed.', {
      action: 'run_script',
      success: true,
      deviceId,
      results,
    });
  }

  private buildTarget(args: Record<string, any>): string {
    if (args.target) {
      return String(args.target);
    }
    const ip = args.ip ? String(args.ip) : '';
    const port = args.port ? Number(args.port) : DEFAULT_ADB_PORT;
    if (!ip) {
      throw new Error('target or ip must be provided for connect.');
    }
    return `${ip}:${port}`;
  }

  private normalizeKeycode(rawKeycode: any): string {
    if (typeof rawKeycode === 'number') {
      return String(rawKeycode);
    }
    const keycode = String(rawKeycode).trim();
    if (!keycode) {
      return '';
    }
    if (/^\d+$/.test(keycode)) {
      return keycode;
    }
    return keycode.startsWith('KEYCODE_') ? keycode : `KEYCODE_${keycode}`;
  }

  private isRokuDeviceId(deviceId: string): boolean {
    return deviceId.startsWith('roku:');
  }

  private parseRokuDeviceId(deviceId: string): { baseUrl: string; ip: string; port: number } {
    const trimmed = deviceId.replace(/^roku:/, '');
    const [ip, portRaw] = trimmed.split(':');
    const port = Number(portRaw || 8060);
    if (!ip || !Number.isFinite(port)) {
      throw new Error(`Invalid Roku device id: ${deviceId}`);
    }
    return {
      baseUrl: `http://${ip}:${port}`,
      ip,
      port,
    };
  }

  private async httpGet(url: string, timeoutMs = 2000): Promise<string> {
    const target = new URL(url);
    const client = target.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const request = client.get(
        {
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          timeout: timeoutMs,
        },
        response => {
          const chunks: Buffer[] = [];
          response.on('data', chunk => chunks.push(Buffer.from(chunk)));
          response.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
        }
      );
      request.on('error', reject);
      request.on('timeout', () => {
        request.destroy();
        reject(new Error('HTTP request timed out'));
      });
    });
  }

  private async httpPost(url: string, timeoutMs = 2000): Promise<string> {
    const target = new URL(url);
    const client = target.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const request = client.request(
        {
          method: 'POST',
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          timeout: timeoutMs,
        },
        response => {
          const chunks: Buffer[] = [];
          response.on('data', chunk => chunks.push(Buffer.from(chunk)));
          response.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
        }
      );
      request.on('error', reject);
      request.on('timeout', () => {
        request.destroy();
        reject(new Error('HTTP request timed out'));
      });
      request.end();
    });
  }

  private async discoverRokuDevices(): Promise<RokuDevice[]> {
    const message = [
      'M-SEARCH * HTTP/1.1',
      'HOST:239.255.255.250:1900',
      'MAN:"ssdp:discover"',
      'MX:2',
      'ST:roku:ecp',
      '',
      '',
    ].join('\r\n');

    return new Promise(resolve => {
      const socket = dgram.createSocket('udp4');
      const discovered = new Map<string, RokuDevice>();

      socket.on('message', async messageBuffer => {
        const response = messageBuffer.toString('utf-8');
        const locationMatch = response
          .split(/\r?\n/)
          .map(line => line.trim())
          .find(line => line.toLowerCase().startsWith('location:'));

        if (!locationMatch) {
          return;
        }

        const location = locationMatch.split(':', 2).length === 2
          ? locationMatch.replace(/^location:\s*/i, '')
          : locationMatch;

        try {
          const url = new URL(location.trim());
          const ip = url.hostname;
          const port = Number(url.port || '8060');
          const id = `roku:${ip}:${port}`;
          if (discovered.has(id)) {
            return;
          }

          const device: RokuDevice = {
            id,
            status: 'online',
            ip,
            port,
          };

          try {
            const infoXml = await this.httpGet(`${url.origin}/query/device-info`);
            const name = this.readXmlTag(infoXml, 'user-device-name');
            const model = this.readXmlTag(infoXml, 'model-name');
            if (name) {
              device.name = name;
            }
            if (model) {
              device.model = model;
            }
          } catch {
            // Ignore failures; still list the Roku by IP.
          }

          discovered.set(id, device);
        } catch {
          return;
        }
      });

      socket.on('error', () => {
        socket.close();
        resolve([]);
      });

      socket.bind(() => {
        try {
          socket.setBroadcast(true);
          socket.setMulticastTTL(2);
          socket.send(Buffer.from(message), 1900, '239.255.255.250');
        } catch {
          socket.close();
          resolve([]);
        }
      });

      setTimeout(() => {
        socket.close();
        resolve(Array.from(discovered.values()));
      }, 2000);
    });
  }

  private readXmlTag(xml: string, tag: string): string | undefined {
    const match = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i'));
    if (!match) {
      return undefined;
    }
    const value = match[1]?.trim();
    return value || undefined;
  }

  private normalizeRokuKey(rawKeycode: any): string {
    const key = typeof rawKeycode === 'number' ? String(rawKeycode) : String(rawKeycode).trim();
    const normalized = key.toUpperCase();
    const map: Record<string, string> = {
      KEYCODE_HOME: 'Home',
      KEYCODE_DPAD_UP: 'Up',
      KEYCODE_DPAD_DOWN: 'Down',
      KEYCODE_DPAD_LEFT: 'Left',
      KEYCODE_DPAD_RIGHT: 'Right',
      KEYCODE_DPAD_CENTER: 'Select',
      KEYCODE_ENTER: 'Enter',
      KEYCODE_BACK: 'Back',
      KEYCODE_MEDIA_PLAY: 'Play',
      KEYCODE_MEDIA_PLAY_PAUSE: 'Play',
      KEYCODE_MEDIA_PAUSE: 'Play',
      KEYCODE_MEDIA_FAST_FORWARD: 'Fwd',
      KEYCODE_MEDIA_REWIND: 'Rev',
      KEYCODE_INFO: 'Info',
      KEYCODE_SEARCH: 'Search',
    };

    if (map[normalized]) {
      return map[normalized];
    }

    if (normalized.startsWith('KEYCODE_')) {
      return normalized.replace('KEYCODE_', '');
    }

    return key;
  }

  private async fetchRokuApps(ip: string, port: number): Promise<Array<{ id: string; name: string }>> {
    const xml = await this.httpGet(`http://${ip}:${port}/query/apps`, 3000);
    const apps: Array<{ id: string; name: string }> = [];
    const appRegex = /<app[^>]*id="([^"]+)"[^>]*>([^<]+)<\/app>/g;
    let match: RegExpExecArray | null;
    while ((match = appRegex.exec(xml))) {
      const id = match[1]?.trim();
      const name = match[2]?.trim();
      if (id && name) {
        apps.push({ id, name });
      }
    }
    return apps;
  }

  private parseIpPort(value: string): { ip: string; port: number } | null {
    const [ip, portRaw] = value.split(':');
    if (!ip || !portRaw) {
      return null;
    }
    const port = Number(portRaw);
    if (!Number.isFinite(port)) {
      return null;
    }
    return { ip, port };
  }
}
