#!/usr/bin/env node
import dgram from 'node:dgram';
import { setTimeout as delay } from 'node:timers/promises';
import { finalizeWebToolOutput } from './shared/runtime';
import { runDiscoverAction } from './actions/discover';
import { runMacroAction } from './actions/macro';
import { runLaunchAction } from './actions/launch';
import { runPlayAction } from './actions/play';

const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;
const DEFAULT_DEVICE_NAME = 'SmartTV 4k';
const DEFAULT_APP_NAME = 'Crunchyroll';
const DEFAULT_QUERY = "JoJo's Bizarre Adventure";
const DEFAULT_WAIT_MS = 1200;
const DEFAULT_KEY_DELAY_MS = 250;
const DEFAULT_SSDP_TIMEOUT_MS = 1500;

const parseJson = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const parseValue = (value: string): unknown => {
  const trimmed = value.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (trimmed === 'undefined') return undefined;

  if (!trimmed.startsWith('0x') && !trimmed.startsWith('0X')) {
    const numeric = Number(trimmed);
    if (!Number.isNaN(numeric) && trimmed !== '') {
      return numeric;
    }
  }

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    return parseJson(trimmed);
  }

  return value;
};

const parseCliArgs = (argv: string[] = process.argv.slice(2)): Record<string, unknown> => {
  const args: Record<string, unknown> = {};

  for (const arg of argv) {
    if (arg.startsWith('--')) continue;
    const trimmed = arg.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          Object.assign(args, parsed);
        }
      } catch {
        // Ignore parse errors
      }
      break;
    }
  }

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;

    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = true;
      continue;
    }

    args[key] = parseValue(next);
    i += 1;
  }

  return args;
};

const parseContextEnv = (): Record<string, unknown> => {
  if (!process.env.CONTEXT) return {};
  try {
    const parsed = JSON.parse(process.env.CONTEXT);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const resolveToolInput = (): Record<string, unknown> => ({
  ...parseContextEnv(),
  ...parseCliArgs(),
});

type ToolAction = 'discover' | 'launch' | 'play' | 'macro';

type ToolInput = {
  action: ToolAction;
  deviceName?: string;
  deviceIp?: string;
  appName?: string;
  query?: string;
  openSearchMacro?: string[];
  confirmPlayMacro?: string[];
  macro?: string[];
  text?: string;
  waitMs?: number;
  keyDelayMs?: number;
  ssdpTimeoutMs?: number;
};

type RokuDevice = {
  name?: string;
  ip: string;
  location?: string;
  model?: string;
  serial?: string;
};

type ToolOutput = {
  success: boolean;
  action?: ToolAction;
  deviceName?: string;
  deviceIp?: string;
  appName?: string;
  appId?: string;
  query?: string;
  steps?: string[];
  devices?: RokuDevice[];
  error?: string;
};

const parseString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const parseNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const parseArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const items = value.map(entry => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean);
  return items.length ? items : undefined;
};

const normalizeInput = (raw: Record<string, unknown>): ToolInput => {
  const action = (parseString(raw.action) || 'play') as ToolAction;
  const allowed: ToolAction[] = ['discover', 'launch', 'play', 'macro'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  return {
    action,
    deviceName: parseString(raw.deviceName) || DEFAULT_DEVICE_NAME,
    deviceIp: parseString(raw.deviceIp),
    appName: parseString(raw.appName) || DEFAULT_APP_NAME,
    query: parseString(raw.query) || DEFAULT_QUERY,
    openSearchMacro: parseArray(raw.openSearchMacro),
    confirmPlayMacro: parseArray(raw.confirmPlayMacro),
    macro: parseArray(raw.macro),
    text: parseString(raw.text),
    waitMs: parseNumber(raw.waitMs) ?? DEFAULT_WAIT_MS,
    keyDelayMs: parseNumber(raw.keyDelayMs) ?? DEFAULT_KEY_DELAY_MS,
    ssdpTimeoutMs: parseNumber(raw.ssdpTimeoutMs) ?? DEFAULT_SSDP_TIMEOUT_MS,
  };
};

const parseHeader = (payload: string, header: string): string | undefined => {
  const match = payload.match(new RegExp(`^${header}:\\s*(.+)$`, 'im'));
  return match ? match[1].trim() : undefined;
};

const parseTag = (xml: string, tag: string): string | undefined => {
  const match = xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`, 'i'));
  return match ? match[1].trim() : undefined;
};

const uniqueBy = <T>(items: T[], keyFn: (item: T) => string): T[] => {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
};

const discoverRoku = async (timeoutMs: number): Promise<RokuDevice[]> => {
  const socket = dgram.createSocket('udp4');
  const responses: RokuDevice[] = [];

  const message = Buffer.from(
    [
      'M-SEARCH * HTTP/1.1',
      `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
      'MAN: "ssdp:discover"',
      'MX: 2',
      'ST: roku:ecp',
      '',
      '',
    ].join('\r\n')
  );

  const cleanup = () => {
    try {
      socket.close();
    } catch {
      // Ignore close errors
    }
  };

  const discoverPromise = new Promise<RokuDevice[]>(resolve => {
    socket.on('message', (msg, rinfo) => {
      const payload = msg.toString('utf-8');
      const location = parseHeader(payload, 'location');
      const ip = rinfo.address;
      if (location) {
        responses.push({ ip, location });
      }
    });

    socket.on('error', () => {
      cleanup();
      resolve([]);
    });

    socket.bind(() => {
      socket.setBroadcast(true);
      socket.setMulticastTTL(2);
      socket.send(message, 0, message.length, SSDP_PORT, SSDP_ADDRESS);
    });

    setTimeout(() => {
      cleanup();
      resolve(uniqueBy(responses, device => device.location || device.ip));
    }, timeoutMs);
  });

  return discoverPromise;
};

const fetchText = async (url: string, timeoutMs = 4000): Promise<string> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
};

const hydrateDeviceInfo = async (device: RokuDevice): Promise<RokuDevice> => {
  if (!device.location) return device;
  try {
    const xml = await fetchText(device.location);
    return {
      ...device,
      name: parseTag(xml, 'friendlyName') || device.name,
      model: parseTag(xml, 'modelName') || device.model,
      serial: parseTag(xml, 'serialNumber') || device.serial,
    };
  } catch {
    return device;
  }
};

const fetchDeviceInfoFromIp = async (ip: string): Promise<RokuDevice> => {
  try {
    const xml = await fetchText(`http://${ip}:8060/query/device-info`);
    return {
      ip,
      name: parseTag(xml, 'friendlyName'),
      model: parseTag(xml, 'modelName'),
      serial: parseTag(xml, 'serialNumber'),
    };
  } catch {
    return { ip };
  }
};

const selectDevice = async (
  input: ToolInput
): Promise<{ device: RokuDevice; devices: RokuDevice[] }> => {
  if (input.deviceIp) {
    const device = await fetchDeviceInfoFromIp(input.deviceIp);
    return { device, devices: [device] };
  }

  const discovered = await discoverRoku(input.ssdpTimeoutMs || DEFAULT_SSDP_TIMEOUT_MS);
  const hydrated = await Promise.all(discovered.map(device => hydrateDeviceInfo(device)));
  const targetName = input.deviceName || DEFAULT_DEVICE_NAME;

  const match = hydrated.find(device =>
    device.name?.toLowerCase().includes(targetName.toLowerCase())
  );

  if (!match) {
    throw new Error(
      `No Roku device named "${targetName}" found. Discovered: ${
        hydrated.map(device => device.name || device.ip).join(', ') || 'none'
      }.`
    );
  }

  return { device: match, devices: hydrated };
};

const fetchAppId = async (baseUrl: string, appName: string): Promise<string> => {
  const xml = await fetchText(`${baseUrl}/query/apps`);
  const matches = [...xml.matchAll(/<app id="(\d+)"[^>]*>([^<]+)<\/app>/g)];
  const normalized = appName.toLowerCase();
  const app = matches.find(match => match[2].trim().toLowerCase().includes(normalized));
  if (!app) {
    const names = matches.map(match => match[2].trim()).filter(Boolean);
    throw new Error(`App "${appName}" not found. Available apps: ${names.join(', ') || 'none'}.`);
  }
  return app[1];
};

const postEcp = async (baseUrl: string, path: string) => {
  const response = await fetch(`${baseUrl}${path}`, { method: 'POST' });
  if (!response.ok) {
    throw new Error(`ECP ${path} failed with HTTP ${response.status}.`);
  }
};

const sendKeypress = async (baseUrl: string, key: string) => {
  await postEcp(baseUrl, `/keypress/${encodeURIComponent(key)}`);
};

const sendText = async (baseUrl: string, text: string, keyDelayMs: number) => {
  for (const char of text) {
    await postEcp(baseUrl, `/keypress/Lit_${encodeURIComponent(char)}`);
    if (keyDelayMs > 0) {
      await delay(keyDelayMs);
    }
  }
};

const runMacro = async (baseUrl: string, macro: string[], keyDelayMs: number, steps: string[]) => {
  for (const entry of macro) {
    const waitMatch = entry.match(/^(wait|sleep)\s*[:=]\s*(\d+)/i);
    if (waitMatch) {
      const waitMs = Number(waitMatch[2]);
      if (Number.isFinite(waitMs) && waitMs > 0) {
        steps.push(`Wait ${waitMs}ms`);
        await delay(waitMs);
      }
      continue;
    }

    steps.push(`Keypress ${entry}`);
    await sendKeypress(baseUrl, entry);
    if (keyDelayMs > 0) {
      await delay(keyDelayMs);
    }
  }
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const steps: string[] = [];

  if (input.action === 'discover') {
    const discovery = await runDiscoverAction(async () => {
      const discovered = await discoverRoku(input.ssdpTimeoutMs || DEFAULT_SSDP_TIMEOUT_MS);
      return Promise.all(discovered.map(device => hydrateDeviceInfo(device)));
    });
    const output: ToolOutput = {
      success: true,
      action: input.action,
      devices: discovery.devices as RokuDevice[],
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
    return;
  }

  const { device, devices } = await selectDevice(input);
  const deviceIp = device.ip;
  const baseUrl = `http://${deviceIp}:8060`;

  if (input.action === 'macro') {
    const macro = input.macro || [];
    if (!macro.length && !input.text) {
      throw new Error('macro or text is required for macro action.');
    }

    steps.push(`Target device ${device.name || device.ip}`);
    if (macro.length) {
      await runMacro(baseUrl, macro, input.keyDelayMs || DEFAULT_KEY_DELAY_MS, steps);
    }
    if (input.text) {
      steps.push(`Type text "${input.text}"`);
      await sendText(baseUrl, input.text, input.keyDelayMs || DEFAULT_KEY_DELAY_MS);
    }

    const output = (await runMacroAction(async () => ({
      success: true,
      action: input.action,
      deviceName: device.name,
      deviceIp,
      steps,
      devices,
    }))) as ToolOutput;
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
    return;
  }

  const appName = input.appName || DEFAULT_APP_NAME;
  const appId = await fetchAppId(baseUrl, appName);

  steps.push('Keypress Home');
  await sendKeypress(baseUrl, 'Home');
  await delay(input.keyDelayMs || DEFAULT_KEY_DELAY_MS);

  steps.push(`Launch ${appName}`);
  await postEcp(baseUrl, `/launch/${appId}`);

  if (input.waitMs && input.waitMs > 0) {
    steps.push(`Wait ${input.waitMs}ms`);
    await delay(input.waitMs);
  }

  if (input.action === 'launch') {
    const output = (await runLaunchAction(async () => ({
      success: true,
      action: input.action,
      deviceName: device.name,
      deviceIp,
      appName,
      appId,
      steps,
      devices,
    }))) as ToolOutput;
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
    return;
  }

  const openSearchMacro = input.openSearchMacro || ['Up', 'Up', 'Right', 'Select'];
  if (openSearchMacro.length) {
    steps.push('Open search UI');
    await runMacro(baseUrl, openSearchMacro, input.keyDelayMs || DEFAULT_KEY_DELAY_MS, steps);
  }

  const query = input.query || DEFAULT_QUERY;
  steps.push(`Type query "${query}"`);
  await sendText(baseUrl, query, input.keyDelayMs || DEFAULT_KEY_DELAY_MS);

  const confirmPlayMacro = input.confirmPlayMacro || ['Select'];
  if (confirmPlayMacro.length) {
    steps.push('Confirm selection');
    await runMacro(baseUrl, confirmPlayMacro, input.keyDelayMs || DEFAULT_KEY_DELAY_MS, steps);
  }

  const output = (await runPlayAction(async () => ({
    success: true,
    action: input.action,
    deviceName: device.name,
    deviceIp,
    appName,
    appId,
    query,
    steps,
    devices,
  }))) as ToolOutput;

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  const output: ToolOutput = {
    success: false,
    action: 'play',
    error: error instanceof Error ? error.message : String(error),
  };
  console.error('[custom_web_smarttv_crunchyroll] Failed:', output.error);
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
