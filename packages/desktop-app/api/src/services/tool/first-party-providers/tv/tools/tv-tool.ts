import { CallToolResult } from '@aglit-ai/types';
import { execFile } from 'child_process';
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

type AdbResult = {
  stdout: string;
  stderr: string;
};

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
    return 'Android TV Control';
  }

  get description(): string {
    return 'Control Android TV devices over ADB (list devices, connect, launch apps, send key events, type text, run shell commands).';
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
        case 'connect':
          return await this.connectDevice(args);
        case 'launch_app':
          return await this.launchApp(args);
        case 'keyevent':
          return await this.sendKeyEvent(args);
        case 'type_text':
          return await this.typeText(args);
        case 'shell':
          return await this.runShell(args);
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

    const result = await this.runAdb(['devices', '-l']);
    const devices = parseAdbDevices(result.stdout, false);
    if (devices.length === 1) {
      return devices[0].id;
    }
    if (devices.length === 0) {
      throw new Error('No connected ADB devices found. Connect a TV or run action=connect.');
    }
    throw new Error(
      'Multiple devices found. Provide deviceId or set AGLIT_TV_DEVICE.'
    );
  }

  private async listDevices(includeOffline: boolean): Promise<CallToolResult> {
    const result = await this.runAdb(['devices', '-l']);
    const devices = parseAdbDevices(result.stdout, includeOffline);

    return buildTextResponse(
      `Found ${devices.length} ADB device(s).`,
      {
        action: 'list_devices',
        success: true,
        devices,
        message: result.stderr || undefined,
      }
    );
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

  private async launchApp(args: Record<string, any>): Promise<CallToolResult> {
    const deviceId = await this.resolveDeviceId(args.deviceId);
    const packageName = args.packageName as string | undefined;
    const activity = args.activity as string | undefined;

    if (!packageName) {
      return buildErrorResponse('packageName is required for launch_app.');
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
}
