import { CallToolResult } from '@aglit-ai/types';
import { execFile, spawn } from 'child_process';
import dgram from 'dgram';
import fs from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

import {
  AndroidTvRemote,
  createAndroidTvRemoteSession,
  pairAndroidTvRemote,
  sendAndroidTvRemoteAppLink,
  sendAndroidTvRemoteKey,
} from '../androidtv-remote';
import { PathManager } from '../../../../../utils/path-manager';
import { ToolExecutionContext } from '../../../tool-provider-types';

const execFileAsync = promisify(execFile);
const DEFAULT_ADB_PORT = 5555;
const DEFAULT_ANDROID_REMOTE_PORT = 6466;
const DEFAULT_ANDROID_PAIRING_PORT = 6467;
const DEFAULT_ANDROID_REMOTE_SERVICE = 'Aglit TV Remote';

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
  mac?: string;
};

type TvScriptStep = {
  type: 'shell' | 'keyevent' | 'text' | 'wait';
  value?: string;
  waitMs?: number;
};

type StoredTvDevice = {
  id: string;
  platform: 'androidtv' | 'roku';
  mac?: string;
  name?: string;
  model?: string;
  ip?: string;
  port?: number;
  lastSeenAt?: string;
  remotePort?: number;
  pairingPort?: number;
  remoteCert?: { key: string; cert: string };
};

type MdnsDevice = {
  id: string;
  name: string;
  ip?: string;
  port?: number;
  serviceType?: string;
};

type AirplayDevice = MdnsDevice & {
  airplayName?: string;
};

type AdbResult = {
  stdout: string;
  stderr: string;
};

type ContinuousPlayMonitor = {
  id: string;
  deviceId: string;
  packageName?: string;
  appLink?: string;
  intervalMs: number;
  startedAt: number;
  playCount: number;
  wakeCount: number;
  launchCount: number;
  timer: NodeJS.Timeout | null;
  running: boolean;
};

// Store running monitors by ID
const continuousPlayMonitors = new Map<string, ContinuousPlayMonitor>();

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

const escapeAppleScriptString = (value: string): string => {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
};

const buildControlCenterSelectScript = (sectionLabel: string, targetName: string): string => {
  const escapedSection = escapeAppleScriptString(sectionLabel);
  const escapedTarget = escapeAppleScriptString(targetName);
  return `
    tell application "System Events"
      if exists process "Control Center" then
        set ccProcess to process "Control Center"
      else
        set ccProcess to process "ControlCenter"
      end if
      tell ccProcess
        set mb to menu bar 1
        set ccItem to first menu bar item of mb whose description contains "Control Center"
        click ccItem
        repeat 20
          if exists window 1 then exit repeat
          delay 0.1
        end repeat
        if not (exists window 1) then error "Control Center window not found"
        set ccWindow to window 1
        if exists (first UI element of ccWindow whose description contains "${escapedSection}") then
          click (first UI element of ccWindow whose description contains "${escapedSection}")
        else if exists (first button of ccWindow whose description contains "${escapedSection}") then
          click (first button of ccWindow whose description contains "${escapedSection}")
        end if
        delay 0.2
        set targetFound to false
        set targetElement to missing value
        repeat with winItem in windows
          if exists (first checkbox of winItem whose title contains "${escapedTarget}") then
            set targetElement to (first checkbox of winItem whose title contains "${escapedTarget}")
            set targetFound to true
            exit repeat
          end if
          if exists (first checkbox of winItem whose description contains "${escapedTarget}") then
            set targetElement to (first checkbox of winItem whose description contains "${escapedTarget}")
            set targetFound to true
            exit repeat
          end if
          if exists (first button of winItem whose title contains "${escapedTarget}") then
            set targetElement to (first button of winItem whose title contains "${escapedTarget}")
            set targetFound to true
            exit repeat
          end if
          if exists (first button of winItem whose description contains "${escapedTarget}") then
            set targetElement to (first button of winItem whose description contains "${escapedTarget}")
            set targetFound to true
            exit repeat
          end if
          if exists (first UI element of winItem whose title contains "${escapedTarget}") then
            set targetElement to (first UI element of winItem whose title contains "${escapedTarget}")
            set targetFound to true
            exit repeat
          end if
          if exists (first UI element of winItem whose description contains "${escapedTarget}") then
            set targetElement to (first UI element of winItem whose description contains "${escapedTarget}")
            set targetFound to true
            exit repeat
          end if
        end repeat
        if targetFound is false then error "AirPlay target not found"
        if targetElement is not missing value then
          click targetElement
        end if
        key code 53
      end tell
    end tell
  `;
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
    return 'Control Android TV (ADB + Android TV Remote) and Roku (ECP) devices. UI dumps, shell, and connect are ADB-only.';
  }

  get categories(): string[] {
    return ['TV', 'Automation'];
  }

  get providerId(): string {
    return 'tv';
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
          return await this.listDevices({
            includeOffline: !!args.includeOffline,
            includeMdns: args.includeMdns !== undefined ? Boolean(args.includeMdns) : false,
            mdnsTimeoutMs: args.mdnsTimeoutMs ? Number(args.mdnsTimeoutMs) : undefined,
          });
        case 'list_tvs':
          return await this.listTvs({
            includeOffline: !!args.includeOffline,
            includePackages: !!args.includePackages,
            includeSystemPackages: !!args.includeSystemPackages,
            includeMdns: args.includeMdns !== undefined ? Boolean(args.includeMdns) : false,
            mdnsTimeoutMs: args.mdnsTimeoutMs ? Number(args.mdnsTimeoutMs) : undefined,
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
        case 'debug_mdns':
          return await this.debugMdns();
        case 'airplay_mirror':
          return await this.airplayMirror(args);
        case 'airplay_media':
          return await this.airplayMedia(args);
        case 'wake':
          return await this.wakeDevice(args);
        case 'continuous_play':
          return await this.continuousPlay(args);
        default:
          return buildErrorResponse(`Unknown action: ${action}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return buildErrorResponse(`TV tool failed: ${message}`);
    }
  }

  private async runAdb(args: string[], options: { timeoutMs?: number } = {}): Promise<AdbResult> {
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
    const remoteDevices = await this.discoverAndroidTvMdns();
    if (adbDevices.length === 0 && rokuDevices.length === 1) {
      return rokuDevices[0].id;
    }
    if (adbDevices.length === 0 && rokuDevices.length === 0 && remoteDevices.length === 1) {
      const remote = remoteDevices[0];
      if (remote.ip && remote.port) {
        return `androidtv-remote:${remote.ip}:${remote.port}`;
      }
      return remote.id;
    }

    if (adbDevices.length === 0 && rokuDevices.length === 0) {
      throw new Error('No connected TV devices found. Connect a TV or run action=connect.');
    }

    throw new Error('Multiple devices found. Provide deviceId or set AGLIT_TV_DEVICE.');
  }

  private async listDevices(options: {
    includeOffline: boolean;
    includeMdns: boolean;
    mdnsTimeoutMs?: number;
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

    const rokuDevices = await this.discoverRokuDevices();
    const mdnsAndroidTvs = options.includeMdns
      ? await this.discoverAndroidTvMdns(options.mdnsTimeoutMs)
      : [];
    const airplayDevices = options.includeMdns
      ? await this.discoverAirplayMdns(options.mdnsTimeoutMs)
      : [];
    const adbIpSet = new Set(
      devices
        .map(device => this.parseIpPort(device.id))
        .filter(Boolean)
        .map(parsed => parsed!.ip)
    );
    const mdnsDevices = mdnsAndroidTvs.filter(device => !device.ip || !adbIpSet.has(device.ip));
    const airplayByIp = new Map(
      airplayDevices.flatMap(device => (device.ip ? [[device.ip, device]] : []))
    );
    const airplayByName = new Map(
      airplayDevices.flatMap(device => (device.name ? [[device.name.toLowerCase(), device]] : []))
    );
    const matchedAirplay = new Set<string>();

    const unifiedDevices = [
      ...devices.map(device => {
        const parsed = this.parseIpPort(device.id);
        const airplay = parsed?.ip ? airplayByIp.get(parsed.ip) : undefined;
        if (airplay?.id) {
          matchedAirplay.add(airplay.id);
        }
        return {
          ...device,
          platform: 'androidtv',
          ...(parsed ? { ip: parsed.ip, port: parsed.port } : {}),
          ...(this.getStoredMac(device.id) ? { mac: this.getStoredMac(device.id) } : {}),
          ...(airplay
            ? { airplayAvailable: true, airplayName: airplay.airplayName ?? airplay.name }
            : {}),
        };
      }),
      ...mdnsDevices.map(device => ({
        id: device.ip && device.port ? `androidtv-remote:${device.ip}:${device.port}` : device.id,
        status: 'mdns',
        platform: 'androidtv',
        ip: device.ip,
        port: device.port,
        name: device.name,
        remoteAvailable: true,
        remotePort: device.port || DEFAULT_ANDROID_REMOTE_PORT,
        pairingPort: DEFAULT_ANDROID_PAIRING_PORT,
        remotePaired: device.ip ? Boolean(this.getStoredDeviceByIp(device.ip)?.remoteCert) : false,
      })),
      ...rokuDevices.map(device => ({
        ...device,
        platform: 'roku',
      })),
    ];
    for (const device of unifiedDevices) {
      const ip = (device as any).ip as string | undefined;
      const name = (device as any).name as string | undefined;
      const airplay = ip
        ? airplayByIp.get(ip)
        : name
          ? airplayByName.get(name.toLowerCase())
          : undefined;
      if (airplay) {
        matchedAirplay.add(airplay.id);
        (device as any).airplayAvailable = true;
        (device as any).airplayName = airplay.airplayName ?? airplay.name;
      }
    }
    for (const device of airplayDevices) {
      if (matchedAirplay.has(device.id)) {
        continue;
      }
      unifiedDevices.push({
        id: device.id,
        platform: 'airplay',
        status: 'mdns',
        ip: device.ip,
        port: device.port,
        name: device.airplayName ?? device.name,
        airplayAvailable: true,
        airplayName: device.airplayName ?? device.name,
      });
    }

    return buildTextResponse(`Found ${unifiedDevices.length} device(s).`, {
      action: 'list_devices',
      success: true,
      devices: unifiedDevices,
      message: adbMessage,
    });
  }

  private async listTvs(options: {
    includeOffline: boolean;
    includePackages: boolean;
    includeSystemPackages: boolean;
    includeMdns: boolean;
    mdnsTimeoutMs?: number;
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
    const airplayDevices = options.includeMdns
      ? await this.discoverAirplayMdns(options.mdnsTimeoutMs)
      : [];
    const airplayByIp = new Map(
      airplayDevices.flatMap(device => (device.ip ? [[device.ip, device]] : []))
    );
    const airplayByName = new Map(
      airplayDevices.flatMap(device => (device.name ? [[device.name.toLowerCase(), device]] : []))
    );
    const matchedAirplay = new Set<string>();
    for (const device of devices) {
      const adbEnabled = device.status === 'device';
      let appsInstalled: string[] | undefined;
      let hasCrunchyroll: boolean | undefined;
      const parsed = this.parseIpPort(device.id);
      let mac: string | undefined;
      const remoteCert = parsed?.ip ? this.getStoredDeviceByIp(parsed.ip)?.remoteCert : undefined;

      if (adbEnabled && options.includePackages) {
        const packageArgs = options.includeSystemPackages
          ? 'pm list packages'
          : 'pm list packages -3';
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
          const airplay = parsed?.ip
            ? airplayByIp.get(parsed.ip)
            : device.model || device.product
              ? airplayByName.get((device.model || device.product || '').toLowerCase())
              : undefined;
          if (airplay?.id) {
            matchedAirplay.add(airplay.id);
          }
          mac = await this.ensureAndroidMac(device.id).catch(() => undefined);
          if (mac) {
            await this.storeDeviceMapping({
              id: device.id,
              platform: 'androidtv',
              mac,
              name: device.model || device.product,
              model: device.model,
              ip: parsed?.ip,
              port: parsed?.port,
            });
          }
          const detailed = appsInstalled.map(app => ({ id: app, name: app }));
          tvs.push({
            ...device,
            platform: 'androidtv',
            adbEnabled,
            ...(parsed ? { ip: parsed.ip, port: parsed.port } : {}),
            ...(mac ? { mac } : {}),
            appsInstalled,
            appsDetailed: detailed,
            ...(hasCrunchyroll !== undefined ? { hasCrunchyroll } : {}),
            ...(remoteCert ? { remoteAvailable: true, remotePaired: true } : {}),
            ...(airplay
              ? { airplayAvailable: true, airplayName: airplay.airplayName ?? airplay.name }
              : {}),
          });
          continue;
        }
      }

      if (adbEnabled) {
        mac = await this.ensureAndroidMac(device.id).catch(() => undefined);
        if (mac) {
          await this.storeDeviceMapping({
            id: device.id,
            platform: 'androidtv',
            mac,
            name: device.model || device.product,
            model: device.model,
            ip: parsed?.ip,
            port: parsed?.port,
          });
        }
      }

      const airplay = parsed?.ip
        ? airplayByIp.get(parsed.ip)
        : device.model || device.product
          ? airplayByName.get((device.model || device.product || '').toLowerCase())
          : undefined;
      if (airplay?.id) {
        matchedAirplay.add(airplay.id);
      }
      tvs.push({
        ...device,
        platform: 'androidtv',
        adbEnabled,
        ...(parsed ? { ip: parsed.ip, port: parsed.port } : {}),
        ...(mac ? { mac } : {}),
        ...(appsInstalled ? { appsInstalled } : {}),
        ...(hasCrunchyroll !== undefined ? { hasCrunchyroll } : {}),
        ...(remoteCert ? { remoteAvailable: true, remotePaired: true } : {}),
        ...(airplay
          ? { airplayAvailable: true, airplayName: airplay.airplayName ?? airplay.name }
          : {}),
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

      if (device.mac) {
        await this.storeDeviceMapping({
          id: device.id,
          platform: 'roku',
          mac: device.mac,
          name: device.name,
          model: device.model,
          ip: device.ip,
          port: device.port,
        });
      }

      const airplay = device.ip
        ? airplayByIp.get(device.ip)
        : device.name
          ? airplayByName.get(device.name.toLowerCase())
          : undefined;
      if (airplay?.id) {
        matchedAirplay.add(airplay.id);
      }
      tvs.push({
        ...device,
        platform: 'roku',
        adbEnabled: false,
        ...(airplay
          ? { airplayAvailable: true, airplayName: airplay.airplayName ?? airplay.name }
          : {}),
        ...(appsInstalled ? { appsInstalled } : {}),
        ...(appsDetailed ? { appsDetailed } : {}),
        ...(hasCrunchyroll !== undefined ? { hasCrunchyroll } : {}),
      });
    }

    const mdnsAndroidTvs =
      options.includeOffline && options.includeMdns
        ? await this.discoverAndroidTvMdns(options.mdnsTimeoutMs)
        : [];
    for (const device of mdnsAndroidTvs) {
      if (device.ip && tvs.some(entry => (entry as any).ip === device.ip)) {
        continue;
      }
      const remotePort = device.port || DEFAULT_ANDROID_REMOTE_PORT;
      const pairingPort = DEFAULT_ANDROID_PAIRING_PORT;
      const stored = device.ip ? this.getStoredDeviceByIp(device.ip) : undefined;
      const remoteCert = stored?.remoteCert;
      const remotePaired = Boolean(remoteCert);
      const deviceId =
        device.ip && Number.isFinite(remotePort)
          ? `androidtv-remote:${device.ip}:${remotePort}`
          : device.id;
      const airplay = device.ip
        ? airplayByIp.get(device.ip)
        : device.name
          ? airplayByName.get(device.name.toLowerCase())
          : undefined;
      if (airplay?.id) {
        matchedAirplay.add(airplay.id);
      }
      if (device.ip) {
        await this.storeDeviceMapping({
          id: deviceId,
          platform: 'androidtv',
          ip: device.ip,
          name: device.name,
          remotePort,
          pairingPort,
          ...(stored?.remoteCert ? { remoteCert: stored.remoteCert } : {}),
        });
      }
      tvs.push({
        id: deviceId,
        platform: 'androidtv',
        status: 'mdns',
        adbEnabled: false,
        ip: device.ip,
        port: device.port,
        name: device.name,
        remoteAvailable: true,
        remotePaired,
        remotePort,
        pairingPort,
        ...(airplay
          ? { airplayAvailable: true, airplayName: airplay.airplayName ?? airplay.name }
          : {}),
      });
    }

    if (options.includeOffline) {
      const stored = Object.values(this.readDeviceStore());
      for (const device of stored) {
        if (tvs.some(entry => (entry as any).id === device.id)) {
          continue;
        }
        if (device.ip && tvs.some(entry => (entry as any).ip === device.ip)) {
          continue;
        }
        const airplay = device.ip
          ? airplayByIp.get(device.ip)
          : device.name
            ? airplayByName.get(device.name.toLowerCase())
            : undefined;
        if (airplay?.id) {
          matchedAirplay.add(airplay.id);
        }
        tvs.push({
          id: device.id,
          platform: device.platform,
          status: 'stored',
          adbEnabled: false,
          ip: device.ip,
          port: device.port,
          name: device.name,
          model: device.model,
          ...(device.mac ? { mac: device.mac } : {}),
          ...(device.remotePort ? { remotePort: device.remotePort } : {}),
          ...(device.pairingPort ? { pairingPort: device.pairingPort } : {}),
          ...(device.remoteCert ? { remotePaired: true, remoteAvailable: true } : {}),
          ...(airplay
            ? { airplayAvailable: true, airplayName: airplay.airplayName ?? airplay.name }
            : {}),
        });
      }
    }

    for (const device of airplayDevices) {
      if (matchedAirplay.has(device.id)) {
        continue;
      }
      tvs.push({
        id: device.id,
        platform: 'airplay',
        status: 'mdns',
        adbEnabled: false,
        ip: device.ip,
        port: device.port,
        name: device.airplayName ?? device.name,
        airplayAvailable: true,
        airplayName: device.airplayName ?? device.name,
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
    await this.maybeWakeBeforeAction(undefined, args, target);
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
    const pairingCode = args.pairingCode ? String(args.pairingCode).trim() : '';
    if (!pairingCode) {
      return buildErrorResponse('pairingCode is required for pair.');
    }

    const pairingProtocol = args.pairingProtocol ? String(args.pairingProtocol) : 'adb';
    if (
      pairingProtocol === 'androidtv-remote' ||
      this.isAndroidTvRemoteDeviceId(String(args.deviceId ?? ''))
    ) {
      const target = this.resolveAndroidTvRemoteTarget(args);
      await this.maybeWakeBeforeAction(undefined, args, target.host);
      const cert = await pairAndroidTvRemote({
        host: target.host,
        port: target.pairingPort,
        serviceName: args.serviceName ? String(args.serviceName) : DEFAULT_ANDROID_REMOTE_SERVICE,
        code: pairingCode,
      });
      const deviceId = `androidtv-remote:${target.host}:${target.remotePort}`;
      await this.storeDeviceMapping({
        id: deviceId,
        platform: 'androidtv',
        ip: target.host,
        remotePort: target.remotePort,
        pairingPort: target.pairingPort,
        remoteCert: cert,
        name: args.name ? String(args.name) : undefined,
      });
      return buildTextResponse(`Android TV remote pairing completed for ${target.host}.`, {
        action: 'pair',
        success: true,
        target: `${target.host}:${target.pairingPort}`,
        protocol: 'androidtv-remote',
      });
    }

    const target = this.buildTarget(args);
    await this.maybeWakeBeforeAction(undefined, args, target);
    const result = await this.runAdb(['pair', target, pairingCode], { timeoutMs: 20000 });
    const payload = {
      action: 'pair',
      success: true,
      target,
      output: result.stdout || result.stderr,
      protocol: 'adb',
    };
    return buildTextResponse(`ADB pairing issued for ${target}.`, payload);
  }

  private async launchApp(args: Record<string, any>): Promise<CallToolResult> {
    const deviceId = await this.resolveDeviceId(args.deviceId);
    await this.maybeWakeBeforeAction(deviceId, args);
    const packageName =
      (args.packageName as string | undefined) || (args.appId as string | undefined);
    const activity = args.activity as string | undefined;
    const params = args.params as Record<string, unknown> | undefined;
    const appLink = args.appLink as string | undefined;

    const inferredAppLink =
      appLink || (typeof params?.appLink === 'string' ? params.appLink : undefined);
    if (!packageName && !inferredAppLink) {
      return buildErrorResponse('packageName/appId or appLink is required for launch_app.');
    }

    if (this.isRokuDeviceId(deviceId)) {
      if (!packageName) {
        return buildErrorResponse('packageName or appId is required for Roku launch_app.');
      }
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

    if (this.isAndroidTvRemoteDeviceId(deviceId)) {
      const target = this.parseAndroidTvRemoteDeviceId(deviceId);
      const cert = this.getAndroidTvRemoteCert(deviceId, target.host);
      if (!cert) {
        return buildErrorResponse(
          'Android TV remote not paired. Run action=pair with pairingProtocol=androidtv-remote.'
        );
      }
      const link = inferredAppLink;
      if (!link) {
        return buildErrorResponse('appLink is required for Android TV remote launch_app.');
      }
      await sendAndroidTvRemoteAppLink({ host: target.host, port: target.port, cert }, link);
      return buildTextResponse('Android TV remote app link sent.', {
        action: 'launch_app',
        success: true,
        deviceId,
        appLink: link,
        protocol: 'androidtv-remote',
      });
    }

    if (!packageName) {
      return buildErrorResponse('packageName or appId is required for ADB launch_app.');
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
    await this.maybeWakeBeforeAction(deviceId, args);
    const rawKeycode = args.keycode;
    if (rawKeycode === undefined || rawKeycode === null || rawKeycode === '') {
      return buildErrorResponse('keycode is required for keyevent.');
    }

    if (this.isRokuDeviceId(deviceId)) {
      const target = this.parseRokuDeviceId(deviceId);
      const keyName = this.normalizeRokuKey(rawKeycode);
      const response = await this.httpPost(
        `${target.baseUrl}/keypress/${encodeURIComponent(keyName)}`
      );
      return buildTextResponse(`Roku key event sent: ${keyName}.`, {
        action: 'keyevent',
        success: true,
        deviceId,
        keycode: String(rawKeycode),
        message: response,
      });
    }

    if (this.isAndroidTvRemoteDeviceId(deviceId)) {
      const target = this.parseAndroidTvRemoteDeviceId(deviceId);
      const cert = this.getAndroidTvRemoteCert(deviceId, target.host);
      if (!cert) {
        return buildErrorResponse(
          'Android TV remote not paired. Run action=pair with pairingProtocol=androidtv-remote.'
        );
      }
      const keycode = this.normalizeAndroidTvRemoteKeycode(rawKeycode);
      if (keycode === null) {
        return buildErrorResponse('Invalid keycode for Android TV remote.');
      }
      const directionRaw = args.direction ? String(args.direction).toUpperCase() : 'SHORT';
      const direction =
        AndroidTvRemote.RemoteDirection[
          directionRaw as keyof typeof AndroidTvRemote.RemoteDirection
        ] ?? AndroidTvRemote.RemoteDirection.SHORT;
      await sendAndroidTvRemoteKey(
        { host: target.host, port: target.port, cert },
        keycode,
        direction
      );
      return buildTextResponse('Android TV remote key sent.', {
        action: 'keyevent',
        success: true,
        deviceId,
        keycode,
        protocol: 'androidtv-remote',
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
    await this.maybeWakeBeforeAction(deviceId, args);
    const text = args.text as string | undefined;
    if (!text) {
      return buildErrorResponse('text is required for type_text.');
    }

    if (this.isRokuDeviceId(deviceId)) {
      const target = this.parseRokuDeviceId(deviceId);
      const response = await this.httpPost(
        `${target.baseUrl}/keypress/Lit_${encodeURIComponent(text)}`
      );
      return buildTextResponse('Roku text input sent.', {
        action: 'type_text',
        success: true,
        deviceId,
        text,
        message: response,
      });
    }

    if (this.isAndroidTvRemoteDeviceId(deviceId)) {
      const target = this.parseAndroidTvRemoteDeviceId(deviceId);
      const cert = this.getAndroidTvRemoteCert(deviceId, target.host);
      if (!cert) {
        return buildErrorResponse(
          'Android TV remote not paired. Run action=pair with pairingProtocol=androidtv-remote.'
        );
      }
      const keycodes = this.buildAndroidTvRemoteTextKeycodes(text);
      const session = await createAndroidTvRemoteSession({
        host: target.host,
        port: target.port,
        cert,
      });
      for (const keycode of keycodes) {
        session.sendKey(keycode, AndroidTvRemote.RemoteDirection.SHORT);
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      session.close();
      return buildTextResponse('Android TV remote text input sent.', {
        action: 'type_text',
        success: true,
        deviceId,
        text,
        protocol: 'androidtv-remote',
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
    await this.maybeWakeBeforeAction(deviceId, args);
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
    await this.maybeWakeBeforeAction(deviceId, args);
    if (this.isRokuDeviceId(deviceId)) {
      return buildErrorResponse('uidump is only supported for Android TV devices.');
    }
    const remotePath = '/sdcard/uidump.xml';

    let dumpResult: AdbResult | null = null;
    try {
      dumpResult = await this.runAdb(['-s', deviceId, 'shell', 'uiautomator', 'dump', remotePath], {
        timeoutMs: 20000,
      });
    } catch (error) {
      // Some devices report idle state errors but still produce a file.
      dumpResult = { stdout: '', stderr: error instanceof Error ? error.message : String(error) };
    }

    const localPath = path.join(os.tmpdir(), `aglit-tv-uidump-${Date.now().toString(36)}.xml`);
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
    await this.maybeWakeBeforeAction(deviceId, args);
    const steps = Array.isArray(args.steps) ? (args.steps as TvScriptStep[]) : [];
    if (!steps.length) {
      return buildErrorResponse('steps are required for run_script.');
    }

    const results: Array<Record<string, unknown>> = [];
    const isRoku = this.isRokuDeviceId(deviceId);
    const isAndroidRemote = this.isAndroidTvRemoteDeviceId(deviceId);
    const remoteTarget = isAndroidRemote ? this.parseAndroidTvRemoteDeviceId(deviceId) : null;
    const remoteCert =
      isAndroidRemote && remoteTarget
        ? this.getAndroidTvRemoteCert(deviceId, remoteTarget.host)
        : null;
    const remoteSession =
      isAndroidRemote && remoteCert && remoteTarget
        ? await createAndroidTvRemoteSession({
            host: remoteTarget.host,
            port: remoteTarget.port,
            cert: remoteCert,
          })
        : null;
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
          } else if (isAndroidRemote) {
            results.push({ type, value, success: false, error: 'Shell steps require ADB.' });
          } else {
            const res = await this.runAdb(['-s', deviceId, 'shell', 'sh', '-c', value], {
              timeoutMs: 20000,
            });
            results.push({ type, value, success: true, stdout: res.stdout, stderr: res.stderr });
          }
        } else if (type === 'keyevent') {
          if (isRoku) {
            const target = this.parseRokuDeviceId(deviceId);
            const keyName = this.normalizeRokuKey(value);
            const res = await this.httpPost(
              `${target.baseUrl}/keypress/${encodeURIComponent(keyName)}`
            );
            results.push({ type, value: keyName, success: true, stdout: res });
          } else if (isAndroidRemote) {
            if (!remoteCert || !remoteTarget) {
              results.push({ type, value, success: false, error: 'Android TV remote not paired.' });
            } else {
              const keycode = this.normalizeAndroidTvRemoteKeycode(value);
              if (keycode === null) {
                results.push({ type, value, success: false, error: 'Invalid keycode.' });
              } else {
                remoteSession?.sendKey(keycode, AndroidTvRemote.RemoteDirection.SHORT);
                results.push({ type, value: keycode, success: true });
              }
            }
          } else {
            const keycode = this.normalizeKeycode(value);
            const res = await this.runAdb(['-s', deviceId, 'shell', 'input', 'keyevent', keycode]);
            results.push({
              type,
              value: keycode,
              success: true,
              stdout: res.stdout,
              stderr: res.stderr,
            });
          }
        } else if (type === 'text') {
          if (isRoku) {
            const target = this.parseRokuDeviceId(deviceId);
            const res = await this.httpPost(
              `${target.baseUrl}/keypress/Lit_${encodeURIComponent(value)}`
            );
            results.push({ type, value, success: true, stdout: res });
          } else if (isAndroidRemote) {
            if (!remoteCert || !remoteTarget) {
              results.push({ type, value, success: false, error: 'Android TV remote not paired.' });
            } else {
              const keycodes = this.buildAndroidTvRemoteTextKeycodes(value);
              for (const keycode of keycodes) {
                remoteSession?.sendKey(keycode, AndroidTvRemote.RemoteDirection.SHORT);
                await new Promise(resolve => setTimeout(resolve, 60));
              }
              results.push({ type, value, success: true });
            }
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

    remoteSession?.close();

    return buildTextResponse('Script executed.', {
      action: 'run_script',
      success: true,
      deviceId,
      results,
    });
  }

  private async airplayMirror(args: Record<string, any>): Promise<CallToolResult> {
    if (process.platform !== 'darwin') {
      return buildErrorResponse('AirPlay mirroring is only supported on macOS.');
    }
    const targetName = args.targetName ? String(args.targetName).trim() : '';
    if (!targetName) {
      return buildErrorResponse('targetName is required for airplay_mirror.');
    }
    const resolved = await this.resolveAirplayTarget(targetName);
    const mode = args.mode ? String(args.mode).toLowerCase() : 'toggle';
    const result = await this.runAppleScript(
      buildControlCenterSelectScript('Screen Mirroring', resolved.targetName)
    );
    return buildTextResponse(`AirPlay mirroring toggled for ${resolved.targetName}.`, {
      action: 'airplay_mirror',
      success: true,
      targetName: resolved.targetName,
      mode,
      message: result,
      candidates: resolved.candidates,
      match: resolved.match,
    });
  }

  private async airplayMedia(args: Record<string, any>): Promise<CallToolResult> {
    if (process.platform !== 'darwin') {
      return buildErrorResponse('AirPlay media is only supported on macOS.');
    }
    const url = args.url ? String(args.url).trim() : '';
    if (!url) {
      return buildErrorResponse('url is required for airplay_media.');
    }
    const targetName = args.targetName ? String(args.targetName).trim() : '';
    const resolved = targetName ? await this.resolveAirplayTarget(targetName) : null;

    await execFileAsync('open', [url]);

    let routeResult: string | undefined;
    if (resolved) {
      routeResult = await this.runAppleScript(
        buildControlCenterSelectScript('Sound', resolved.targetName)
      );
    }

    return buildTextResponse('AirPlay media launch attempted.', {
      action: 'airplay_media',
      success: true,
      url,
      targetName: resolved?.targetName || undefined,
      message: routeResult,
      note: 'AirPlay routing uses Control Center UI automation and may require Accessibility permissions.',
      ...(resolved ? { candidates: resolved.candidates, match: resolved.match } : {}),
    });
  }

  private async runAppleScript(script: string): Promise<string> {
    const result = await execFileAsync('/usr/bin/osascript', ['-e', script], {
      timeout: 10000,
    });
    return (result.stdout || result.stderr || '').trim();
  }

  private async resolveAirplayTarget(targetName: string): Promise<{
    targetName: string;
    candidates: string[];
    match: 'exact' | 'contains' | 'fallback' | 'none';
  }> {
    const trimmed = targetName.trim();
    const candidates = await this.discoverAirplayMdns(800);
    const names = Array.from(
      new Set(
        candidates
          .map(device => device.airplayName || device.name)
          .filter((name): name is string => Boolean(name && name.trim()))
      )
    );
    if (names.length === 0) {
      return { targetName: trimmed, candidates: [], match: 'none' };
    }
    const exact = names.find(name => name.toLowerCase() === trimmed.toLowerCase());
    if (exact) {
      return { targetName: exact, candidates: names, match: 'exact' };
    }
    const contains = names.find(name => name.toLowerCase().includes(trimmed.toLowerCase()));
    if (contains) {
      return { targetName: contains, candidates: names, match: 'contains' };
    }
    return { targetName: trimmed, candidates: names, match: 'fallback' };
  }

  private async debugMdns(): Promise<CallToolResult> {
    if (process.platform !== 'darwin') {
      return buildErrorResponse('mDNS debug is only available on macOS.');
    }

    const types = [
      '_adb-tls-connect._tcp',
      '_adb-tls-pairing._tcp',
      '_androidtvremote2._tcp',
      '_airplay._tcp',
      '_raop._tcp',
    ];

    const results = await Promise.all(
      types.map(async type => {
        const browseOutput = await this.runDnsSd(['-B', type, 'local.'], 1500);
        const instances = this.parseDnsSdBrowse(browseOutput, type);
        const resolved = await Promise.all(
          instances.map(async instance => {
            const lookupOutput = await this.runDnsSd(['-L', instance, type, 'local.'], 1500);
            const hostMatch = lookupOutput.match(
              /can be reached at ([^ ]+?)(?::(\d+))?(?:\s+(\d+))?/i
            );
            const rawHost = hostMatch?.[1];
            const portRaw = hostMatch?.[2] || hostMatch?.[3];
            const host = rawHost ? rawHost.replace(/:\d+$/, '') : undefined;
            const ipOutput = host ? await this.runDnsSd(['-G', 'v4', host], 1200) : '';
            const ipMatch = ipOutput.match(/A\s+(\d+\.\d+\.\d+\.\d+)/);
            return {
              instance,
              lookupOutput,
              host,
              port: portRaw ? Number(portRaw) : undefined,
              ipOutput,
              ip: ipMatch?.[1],
            };
          })
        );
        return { type, browseOutput, instances, resolved };
      })
    );

    return buildTextResponse('mDNS scan complete.', {
      action: 'debug_mdns',
      success: true,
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

  private resolveAndroidTvRemoteTarget(args: Record<string, any>): {
    host: string;
    remotePort: number;
    pairingPort: number;
  } {
    if (args.deviceId && this.isAndroidTvRemoteDeviceId(String(args.deviceId))) {
      const parsed = this.parseAndroidTvRemoteDeviceId(String(args.deviceId));
      return {
        host: parsed.host,
        remotePort: parsed.port,
        pairingPort: DEFAULT_ANDROID_PAIRING_PORT,
      };
    }
    const host = args.ip ? String(args.ip) : '';
    if (!host) {
      throw new Error('deviceId or ip is required for Android TV remote actions.');
    }
    const remotePort = args.remotePort ? Number(args.remotePort) : DEFAULT_ANDROID_REMOTE_PORT;
    const pairingPort = args.pairingPort ? Number(args.pairingPort) : DEFAULT_ANDROID_PAIRING_PORT;
    return { host, remotePort, pairingPort };
  }

  private getAndroidTvRemoteCert(
    deviceId?: string,
    ip?: string
  ): { key: string; cert: string } | null {
    if (deviceId) {
      const stored = this.getStoredDevice(deviceId);
      if (stored?.remoteCert) {
        return stored.remoteCert;
      }
    }
    if (ip) {
      const storedByIp = this.getStoredDeviceByIp(ip);
      if (storedByIp?.remoteCert) {
        return storedByIp.remoteCert;
      }
    }
    return null;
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

  private isAndroidTvRemoteDeviceId(deviceId: string): boolean {
    return deviceId.startsWith('androidtv-remote:');
  }

  private parseAndroidTvRemoteDeviceId(deviceId: string): { host: string; port: number } {
    const trimmed = deviceId.replace(/^androidtv-remote:/, '');
    const [host, portRaw] = trimmed.split(':');
    const port = Number(portRaw || DEFAULT_ANDROID_REMOTE_PORT);
    if (!host || !Number.isFinite(port)) {
      throw new Error(`Invalid Android TV remote device id: ${deviceId}`);
    }
    return { host, port };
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

        const location =
          locationMatch.split(':', 2).length === 2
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
            const mac =
              this.readXmlTag(infoXml, 'wifi-mac') || this.readXmlTag(infoXml, 'ethernet-mac');
            if (name) {
              device.name = name;
            }
            if (model) {
              device.model = model;
            }
            if (mac) {
              device.mac = mac;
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

  private async continuousPlay(args: Record<string, any>): Promise<CallToolResult> {
    const mode = (args.mode as string | undefined) || 'start';
    const deviceId = args.deviceId as string | undefined;
    const packageName = args.packageName as string | undefined;
    const appLink = args.appLink as string | undefined;
    const intervalMs = args.intervalMs ? Number(args.intervalMs) : 3000;
    const durationMs = args.durationMs ? Number(args.durationMs) : 0;

    // Handle stop mode
    if (mode === 'stop') {
      const monitorId = args.monitorId as string | undefined;
      if (monitorId) {
        const monitor = continuousPlayMonitors.get(monitorId);
        if (monitor) {
          monitor.running = false;
          if (monitor.timer) {
            clearInterval(monitor.timer);
            monitor.timer = null;
          }
          continuousPlayMonitors.delete(monitorId);
          return buildTextResponse('Continuous play monitor stopped.', {
            action: 'continuous_play',
            success: true,
            mode: 'stop',
            monitorId,
            status: 'stopped',
            playCount: monitor.playCount,
            wakeCount: monitor.wakeCount,
            launchCount: monitor.launchCount,
          });
        }
        return buildErrorResponse('Monitor not found.', {
          action: 'continuous_play',
          success: false,
          mode: 'stop',
          monitorId,
          status: 'not_found',
        });
      }
      // Stop all monitors for this device
      let stopped = 0;
      for (const [id, monitor] of continuousPlayMonitors) {
        if (!deviceId || monitor.deviceId === deviceId) {
          monitor.running = false;
          if (monitor.timer) {
            clearInterval(monitor.timer);
            monitor.timer = null;
          }
          continuousPlayMonitors.delete(id);
          stopped++;
        }
      }
      return buildTextResponse(`Stopped ${stopped} continuous play monitor(s).`, {
        action: 'continuous_play',
        success: true,
        mode: 'stop',
        status: 'stopped',
        stoppedCount: stopped,
      });
    }

    // Handle status mode
    if (mode === 'status') {
      const monitors = Array.from(continuousPlayMonitors.values())
        .filter(m => !deviceId || m.deviceId === deviceId)
        .map(m => ({
          monitorId: m.id,
          deviceId: m.deviceId,
          packageName: m.packageName,
          appLink: m.appLink,
          intervalMs: m.intervalMs,
          running: m.running,
          playCount: m.playCount,
          wakeCount: m.wakeCount,
          launchCount: m.launchCount,
          runningForMs: Date.now() - m.startedAt,
        }));
      return buildTextResponse(`Found ${monitors.length} active monitor(s).`, {
        action: 'continuous_play',
        success: true,
        mode: 'status',
        monitors,
      });
    }

    // Start mode
    const resolvedDeviceId = await this.resolveDeviceId(deviceId);
    await this.maybeWakeBeforeAction(resolvedDeviceId, args);

    const monitorId = `cpm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const monitor: ContinuousPlayMonitor = {
      id: monitorId,
      deviceId: resolvedDeviceId,
      packageName,
      appLink,
      intervalMs,
      startedAt: Date.now(),
      playCount: 0,
      wakeCount: 0,
      launchCount: 0,
      timer: null,
      running: true,
    };

    const checkAndPlay = async () => {
      if (!monitor.running) return;

      try {
        // Check if device is reachable
        const echoResult = await this.runAdb(['-s', resolvedDeviceId, 'shell', 'echo', 'ok'], {
          timeoutMs: 5000,
        }).catch(() => null);

        if (!echoResult || !echoResult.stdout.includes('ok')) {
          // Device not reachable, try to wake and reconnect
          const stored = this.getStoredDevice(resolvedDeviceId);
          if (stored?.mac) {
            await this.sendWakeOnLan(stored.mac, stored.ip);
            monitor.wakeCount++;
          }
          const parsed = this.parseIpPort(resolvedDeviceId);
          if (parsed) {
            await this.runAdb(['connect', `${parsed.ip}:${parsed.port}`], {
              timeoutMs: 10000,
            }).catch(() => {});
          }
          return;
        }

        // Check if target app is in foreground
        if (packageName || appLink) {
          const activityResult = await this.runAdb(
            ['-s', resolvedDeviceId, 'shell', 'dumpsys', 'activity', 'activities'],
            { timeoutMs: 10000 }
          ).catch(() => null);

          const targetPackage = packageName || (appLink ? appLink.split('://')[0] : null);
          const isInForeground = activityResult?.stdout?.includes(targetPackage || '');

          if (!isInForeground && appLink) {
            // Launch the app
            await this.runAdb(
              [
                '-s',
                resolvedDeviceId,
                'shell',
                'am',
                'start',
                '-a',
                'android.intent.action.VIEW',
                '-d',
                appLink,
              ],
              { timeoutMs: 10000 }
            ).catch(() => {});
            monitor.launchCount++;

            // Wait for app to load and press select to start playback
            await new Promise(resolve => setTimeout(resolve, 2000));
            await this.runAdb(
              ['-s', resolvedDeviceId, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_CENTER'],
              { timeoutMs: 5000 }
            ).catch(() => {});
            await new Promise(resolve => setTimeout(resolve, 1000));
            await this.runAdb(
              ['-s', resolvedDeviceId, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_CENTER'],
              { timeoutMs: 5000 }
            ).catch(() => {});
          }
        }

        // Check playback state
        const mediaResult = await this.runAdb(
          ['-s', resolvedDeviceId, 'shell', 'dumpsys', 'media_session'],
          { timeoutMs: 10000 }
        ).catch(() => null);

        const stateMatch = mediaResult?.stdout?.match(/state=(\d+)/);
        const playbackState = stateMatch ? parseInt(stateMatch[1], 10) : -1;

        // state=3 is playing, anything else needs play command
        if (playbackState !== 3) {
          await this.runAdb(
            ['-s', resolvedDeviceId, 'shell', 'input', 'keyevent', 'KEYCODE_MEDIA_PLAY'],
            { timeoutMs: 5000 }
          ).catch(() => {});
          monitor.playCount++;

          // If stopped (state=1), also try launching
          if (playbackState === 1 && appLink) {
            await this.runAdb(
              [
                '-s',
                resolvedDeviceId,
                'shell',
                'am',
                'start',
                '-a',
                'android.intent.action.VIEW',
                '-d',
                appLink,
              ],
              { timeoutMs: 10000 }
            ).catch(() => {});
            monitor.launchCount++;
            await new Promise(resolve => setTimeout(resolve, 2000));
            await this.runAdb(
              ['-s', resolvedDeviceId, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_CENTER'],
              { timeoutMs: 5000 }
            ).catch(() => {});
          }
        }
      } catch {
        // Ignore errors in background monitoring
      }
    };

    // Start the monitor
    monitor.timer = setInterval(checkAndPlay, intervalMs);
    continuousPlayMonitors.set(monitorId, monitor);

    // Run first check immediately
    void checkAndPlay();

    // If duration is set, schedule stop
    if (durationMs > 0) {
      setTimeout(() => {
        if (monitor.running) {
          monitor.running = false;
          if (monitor.timer) {
            clearInterval(monitor.timer);
            monitor.timer = null;
          }
          continuousPlayMonitors.delete(monitorId);
        }
      }, durationMs);
    }

    return buildTextResponse('Continuous play monitor started.', {
      action: 'continuous_play',
      success: true,
      mode: 'start',
      monitorId,
      deviceId: resolvedDeviceId,
      packageName,
      appLink,
      intervalMs,
      status: 'running',
      message:
        durationMs > 0
          ? `Monitor will run for ${durationMs}ms`
          : 'Monitor running indefinitely. Use mode=stop to stop.',
    });
  }

  private async wakeDevice(args: Record<string, any>): Promise<CallToolResult> {
    const deviceId = args.deviceId as string | undefined;
    const mac = args.mac ? String(args.mac) : undefined;
    const resolved = deviceId ? this.getStoredDevice(deviceId) : undefined;
    const wakeMac = mac || resolved?.mac;
    if (!wakeMac) {
      return buildErrorResponse('mac is required for wake when no stored mapping exists.');
    }

    await this.sendWakeOnLan(wakeMac, resolved?.ip);
    return buildTextResponse('Wake-on-LAN packet sent.', {
      action: 'wake',
      success: true,
      deviceId,
      mac: wakeMac,
    });
  }

  private async maybeWakeBeforeAction(
    deviceId: string | undefined,
    args: Record<string, any>,
    fallbackTarget?: string
  ): Promise<void> {
    const wakeBefore = args.wakeBefore !== undefined ? Boolean(args.wakeBefore) : true;
    if (!wakeBefore) {
      return;
    }
    const explicitMac = args.wakeMac ? String(args.wakeMac) : undefined;
    const resolved = deviceId ? this.getStoredDevice(deviceId) : undefined;
    const targetMac = explicitMac || resolved?.mac;
    if (!targetMac) {
      return;
    }
    const ipHint = resolved?.ip || (fallbackTarget ? fallbackTarget.split(':')[0] : undefined);
    await this.sendWakeOnLan(targetMac, ipHint);
  }

  private async sendWakeOnLan(mac: string, ipHint?: string): Promise<void> {
    const normalized = mac.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
    if (normalized.length !== 12) {
      throw new Error(`Invalid MAC address: ${mac}`);
    }
    const macBytes = Buffer.from(normalized, 'hex');
    const payload = Buffer.alloc(6 + 16 * 6, 0xff);
    for (let i = 0; i < 16; i += 1) {
      macBytes.copy(payload, 6 + i * 6);
    }

    const targets = new Set<string>(['255.255.255.255']);
    if (ipHint) {
      const parts = ipHint.split('.');
      if (parts.length === 4) {
        parts[3] = '255';
        targets.add(parts.join('.'));
      }
    }

    await new Promise<void>((resolve, reject) => {
      const socket = dgram.createSocket('udp4');
      socket.once('error', err => {
        socket.close();
        reject(err);
      });
      socket.bind(() => {
        socket.setBroadcast(true);
        for (const target of targets) {
          socket.send(payload, 9, target);
        }
        socket.close();
        resolve();
      });
    });
  }

  private ensureDeviceStorePath(): string {
    const base = PathManager.getUserDataPath();
    const dir = path.join(base, 'devices');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return path.join(dir, 'tv-mappings.json');
  }

  private readDeviceStore(): Record<string, StoredTvDevice> {
    const filePath = this.ensureDeviceStorePath();
    if (!fs.existsSync(filePath)) {
      return {};
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, StoredTvDevice>;
      }
    } catch {
      return {};
    }
    return {};
  }

  private writeDeviceStore(store: Record<string, StoredTvDevice>): void {
    const filePath = this.ensureDeviceStorePath();
    fs.writeFileSync(filePath, JSON.stringify(store, null, 2), 'utf-8');
  }

  private async storeDeviceMapping(update: StoredTvDevice): Promise<void> {
    const store = this.readDeviceStore();
    store[update.id] = {
      ...(store[update.id] || {}),
      ...update,
      lastSeenAt: new Date().toISOString(),
    };
    this.writeDeviceStore(store);
  }

  private getStoredDevice(deviceId: string): StoredTvDevice | undefined {
    const store = this.readDeviceStore();
    return store[deviceId];
  }

  private getStoredMac(deviceId: string): string | undefined {
    return this.getStoredDevice(deviceId)?.mac;
  }

  private getStoredDeviceByIp(ip: string): StoredTvDevice | undefined {
    const store = this.readDeviceStore();
    return Object.values(store).find(entry => entry.ip === ip);
  }

  private async ensureAndroidMac(deviceId: string): Promise<string | undefined> {
    const stored = this.getStoredMac(deviceId);
    if (stored) {
      return stored;
    }
    const candidates = ['wlan0', 'eth0'];
    for (const iface of candidates) {
      const result = await this.runAdb([
        '-s',
        deviceId,
        'shell',
        'cat',
        `/sys/class/net/${iface}/address`,
      ]);
      const mac = result.stdout.trim();
      if (mac && mac !== '00:00:00:00:00:00') {
        return mac;
      }
    }
    return undefined;
  }

  private async fetchRokuApps(
    ip: string,
    port: number
  ): Promise<Array<{ id: string; name: string }>> {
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

  private async discoverAndroidTvMdns(timeoutMs?: number): Promise<MdnsDevice[]> {
    if (process.platform !== 'darwin') {
      return [];
    }

    const scanTimeout = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 900;
    const types = ['_adb-tls-connect._tcp', '_adb-tls-pairing._tcp', '_androidtvremote2._tcp'];

    const discovered: MdnsDevice[] = [];
    await Promise.all(
      types.map(async type => {
        const browseOutput = await this.runDnsSd(['-B', type, 'local.'], scanTimeout);
        const instances = this.parseDnsSdBrowse(browseOutput, type);
        const resolvedEntries = await Promise.all(
          instances.map(async instance => {
            const resolved = await this.resolveDnsSdInstance(instance, type, scanTimeout);
            if (!resolved) {
              return null;
            }
            return {
              id: `androidtv-mdns:${resolved.ip ?? resolved.host}:${resolved.port ?? 'unknown'}`,
              name: instance,
              ip: resolved.ip,
              port: resolved.port,
              serviceType: type,
            } satisfies MdnsDevice;
          })
        );
        for (const entry of resolvedEntries) {
          if (!entry) {
            continue;
          }
          if (!discovered.some(existing => existing.id === entry.id)) {
            discovered.push(entry);
          }
        }
      })
    );

    return discovered;
  }

  private async discoverAirplayMdns(timeoutMs?: number): Promise<AirplayDevice[]> {
    if (process.platform !== 'darwin') {
      return [];
    }

    const scanTimeout = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 900;
    const types = ['_airplay._tcp', '_raop._tcp'];
    const discovered: AirplayDevice[] = [];

    await Promise.all(
      types.map(async type => {
        const browseOutput = await this.runDnsSd(['-B', type, 'local.'], scanTimeout);
        const instances = this.parseDnsSdBrowse(browseOutput, type);
        const resolvedEntries = await Promise.all(
          instances.map(async instance => {
            const resolved = await this.resolveDnsSdInstance(instance, type, scanTimeout);
            if (!resolved) {
              return null;
            }
            const airplayName = this.parseAirplayInstanceName(instance, type);
            return {
              id: `airplay-mdns:${resolved.ip ?? resolved.host}:${resolved.port ?? 'unknown'}`,
              name: instance,
              airplayName,
              ip: resolved.ip,
              port: resolved.port,
              serviceType: type,
            } satisfies AirplayDevice;
          })
        );
        for (const entry of resolvedEntries) {
          if (!entry) {
            continue;
          }
          if (!discovered.some(existing => existing.id === entry.id)) {
            discovered.push(entry);
          }
        }
      })
    );

    return discovered;
  }

  private async resolveDnsSdInstance(
    instance: string,
    type: string,
    timeoutMs: number
  ): Promise<{ host?: string; ip?: string; port?: number } | null> {
    const lookupOutput = await this.runDnsSd(['-L', instance, type, 'local.'], timeoutMs);
    const reachIndex = lookupOutput.indexOf('can be reached at ');
    if (reachIndex === -1) {
      return null;
    }
    const afterReach = lookupOutput.slice(reachIndex + 'can be reached at '.length).trim();
    const tokens = afterReach.split(/\s+/);
    const hostToken = tokens[0];
    const hostMatch = hostToken.match(/^(.+?)(?::(\d+))?$/);
    const rawHost = hostMatch?.[1];
    const tokenPort = hostMatch?.[2];
    const spacePort = tokens[1] && /^\d+$/.test(tokens[1]) ? tokens[1] : undefined;
    const portRaw = tokenPort || spacePort;
    if (!rawHost) {
      return null;
    }
    const host = rawHost.replace(/:\d+$/, '');
    const port = portRaw ? Number(portRaw) : NaN;
    let ip: string | undefined;
    const ipOutput = await this.runDnsSd(['-G', 'v4', host], timeoutMs);
    const ipMatch = ipOutput.match(/A\s+(\d+\.\d+\.\d+\.\d+)/);
    if (ipMatch) {
      ip = ipMatch[1];
    }
    return { host, ip, port: Number.isFinite(port) ? port : undefined };
  }

  private parseAirplayInstanceName(instance: string, type: string): string | undefined {
    if (type === '_raop._tcp') {
      const atIndex = instance.indexOf('@');
      if (atIndex > -1 && atIndex < instance.length - 1) {
        return instance.slice(atIndex + 1).trim() || instance;
      }
    }
    return instance;
  }

  private normalizeAndroidTvRemoteKeycode(rawKeycode: any): number | null {
    if (typeof rawKeycode === 'number') {
      return rawKeycode;
    }
    const keycode = String(rawKeycode).trim();
    if (!keycode) {
      return null;
    }
    if (/^\d+$/.test(keycode)) {
      return Number(keycode);
    }
    const normalized = keycode.startsWith('KEYCODE_') ? keycode : `KEYCODE_${keycode}`;
    return (
      AndroidTvRemote.RemoteKeyCode[normalized as keyof typeof AndroidTvRemote.RemoteKeyCode] ??
      null
    );
  }

  private buildAndroidTvRemoteTextKeycodes(text: string): number[] {
    const keycodes: number[] = [];
    for (const char of text) {
      if (char === ' ') {
        keycodes.push(AndroidTvRemote.RemoteKeyCode.KEYCODE_SPACE);
        continue;
      }
      if (char >= '0' && char <= '9') {
        keycodes.push(
          AndroidTvRemote.RemoteKeyCode[
            `KEYCODE_${char}` as keyof typeof AndroidTvRemote.RemoteKeyCode
          ]
        );
        continue;
      }
      const upper = char.toUpperCase();
      if (upper >= 'A' && upper <= 'Z') {
        keycodes.push(
          AndroidTvRemote.RemoteKeyCode[
            `KEYCODE_${upper}` as keyof typeof AndroidTvRemote.RemoteKeyCode
          ]
        );
      }
    }
    return keycodes;
  }

  private parseDnsSdBrowse(output: string, type: string): string[] {
    const instances: string[] = [];
    const lines = output.split(/\r?\n/);
    for (const line of lines) {
      if (!line.includes(type)) {
        continue;
      }
      if (!/\bAdd\b/.test(line)) {
        continue;
      }
      const typeIndex = line.indexOf(type);
      if (typeIndex === -1) {
        continue;
      }
      const instanceRaw = line.slice(typeIndex + type.length).trim();
      if (!instanceRaw) {
        continue;
      }
      const instance = instanceRaw
        .replace(/^\./, '')
        .replace(/\.local\.?$/, '')
        .trim();
      if (instance) {
        instances.push(instance);
      }
    }
    return Array.from(new Set(instances));
  }

  private async runDnsSd(args: string[], timeoutMs: number): Promise<string> {
    return new Promise(resolve => {
      const child = spawn('dns-sd', args);
      let stdout = '';
      let stderr = '';
      const timeout = setTimeout(() => {
        child.kill('SIGTERM');
      }, timeoutMs);

      child.stdout.on('data', chunk => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', chunk => {
        stderr += chunk.toString();
      });
      child.on('close', () => {
        clearTimeout(timeout);
        resolve(stdout || stderr);
      });
      child.on('error', () => {
        clearTimeout(timeout);
        resolve('');
      });
    });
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
