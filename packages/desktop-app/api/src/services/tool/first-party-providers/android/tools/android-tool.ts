import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { installedAndroidVideoServer } from './android-video-installation';
import { dispatchNativeDeviceAction } from '../../../../devices/device-control-events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ChildProcess, execFile, spawn } from 'child_process';

import { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { discoverGuestDefaultGateway, isTartVmnetGateway } from '../../common/tart-guest-gateway';
import { openAndroidVideoStream } from './android-video-source';
import { Readable } from 'node:stream';
import { admitRegisteredDevice } from '../../../../devices/registered-device-admission';
import { container } from 'tsyringe';
import { publishRegisteredDeviceToolStream } from '../../../../devices/registered-device-tool-stream';
import { androidVerificationEditor, fillRevealedAndroidVerification } from './android-verification-input';

type AdbDevice = {
  serial: string;
  state: string;
  model?: string;
  product?: string;
  device?: string;
  transportId?: string;
};

type ProcessResult = { stdout: Buffer; stderr: Buffer };

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_STREAM_MAX_FPS = 15;
const DEFAULT_STREAM_MAX_SIZE = 1024;
const MAX_ACTIVE_STREAMS = 2;
const SCRCPY_START_TIMEOUT_MS = 5000;
const ANDROID_KEYCODES: Record<string, string> = {
  home: '3',
  back: '4',
  call: '5',
  endcall: '6',
  enter: '66',
  menu: '82',
  power: '26',
  lock: '26',
  camera: '27',
  search: '84',
  'volume-up': '24',
  volume_up: '24',
  'volume-down': '25',
  volume_down: '25',
  mute: '164',
};

const sanitizePathPart = (value: string): string => value.replace(/[^a-zA-Z0-9._-]/g, '-');

const defaultUserDataPath = (): string =>
  process.env.AGLIT_USER_DATA_PATH ||
  (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI')
    : path.join(os.homedir(), '.aglit-ai'));

const normalizeAction = (value: unknown): string =>
  (typeof value === 'string' ? value.trim().toLowerCase() : '').replace(/-/g, '_');

const parseAdbDevices = (output: string): AdbDevice[] => {
  const devices: AdbDevice[] = [];
  for (const line of output.split(/\r?\n/).slice(1)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('*')) continue;
    const [serial, state, ...metadata] = trimmed.split(/\s+/);
    if (!serial || !state) continue;
    const fields = Object.fromEntries(
      metadata
        .map(value => value.split(/:(.*)/s))
        .filter(parts => parts.length >= 2 && parts[0])
        .map(parts => [parts[0], parts[1]])
    );
    devices.push({
      serial,
      state,
      model: fields.model,
      product: fields.product,
      device: fields.device,
      transportId: fields.transport_id,
    });
  }
  return devices;
};

export class AndroidTool extends BaseTool {
  private static readonly streams = new Map<string, ChildProcess>();
  private hostAdbPrefix: string[] | null = null;

  get id(): string {
    return 'p1_android';
  }

  get categories(): string[] {
    return ['Device', 'Mobile', 'Android'];
  }

  /** Explicit loopback endpoint only when this original user's platform tools exist. */
  localAdbEndpoint(): { host: string; port: number } | null {
    const executable = this.adbPath();
    return path.isAbsolute(executable) && fs.existsSync(executable)
      ? { host: '127.0.0.1', port: 5037 } : null;
  }

  /** Private discovery on the provisioned original host; never use the default ADB server. */
  async listRegisteredDevices(connection: { host: string; port: number }, signal?: AbortSignal): Promise<AdbDevice[]> {
    const result = await this.runAdb(['-H', connection.host, '-P', String(connection.port), 'devices', '-l'],
      { timeoutMs: 15000, maxBuffer: 65536, signal });
    return parseAdbDevices(result.stdout.toString('utf8'));
  }

  /** Read identity from the selected existing runtime; never starts an emulator. */
  async isRegisteredEmulator(connection: { host: string; port: number; serial: string }, signal?: AbortSignal): Promise<boolean> {
    const result = await this.runAdb(['-H', connection.host, '-P', String(connection.port),
      '-s', connection.serial, 'shell', 'getprop', 'ro.kernel.qemu'],
    { timeoutMs: 15000, maxBuffer: 1024, signal });
    return result.stdout.toString('utf8').trim() === '1';
  }

  async registeredEmulatorName(connection: { host: string; port: number; serial: string }, signal?: AbortSignal): Promise<string> {
    const target = ['-H', connection.host, '-P', String(connection.port), '-s', connection.serial];
    const options = { timeoutMs: 15000, maxBuffer: 1024, signal };
    // The adb client resolves "emu" commands against its own loopback, even
    // when -H points at the device's original control host. Read through its
    // admitted ADB transport first so a VM identifies the actual host emulator.
    const property = await this.runAdb([...target, 'shell', 'getprop', 'ro.boot.qemu.avd_name'], options);
    const avdName = property.stdout.toString('utf8').trim();
    if (/^[A-Za-z0-9._-]{1,128}$/.test(avdName)) return avdName;
    // Keep the existing local console read for older host-local AVDs.
    const local = this.localAdbEndpoint();
    if (avdName || connection.host !== local?.host || connection.port !== local?.port) {
      throw Error('Unable to identify the existing Android emulator through its original ADB host');
    }
    const result = await this.runAdb([...target, 'emu', 'avd', 'name'], options);
    const lines = result.stdout.toString('utf8').trim().split(/\r?\n/);
    if (lines.length !== 2 || lines[1] !== 'OK' || !/^[A-Za-z0-9._-]{1,128}$/.test(lines[0]))
      throw Error('Unable to identify the existing Android emulator');
    return lines[0];
  }

  private async assertRegisteredRuntime(connection: { host: string; port: number; serial: string; avdName?: string }) {
    if (connection.avdName) {
      if (!/^emulator-[0-9]+$/.test(connection.serial) || !await this.isRegisteredEmulator(connection) ||
          await this.registeredEmulatorName(connection) !== connection.avdName)
        throw Error('Reconnect the registered Android emulator on its original host');
    } else if (connection.serial.startsWith('emulator-')) {
      throw Error('Android emulator requires an explicit runtime registration');
    }
  }

  async executeRegisteredAction(
    action: string,
    args: Record<string, unknown>,
    connection: { host: string; port: number; serial: string; avdName?: string },
    context?: ToolExecutionContext
  ): Promise<void> {
    await this.assertRegisteredRuntime(connection);
    // Each dispatch owns its adapter configuration; concurrent devices cannot
    // overwrite a singleton's ADB host or fall back to the default serial.
    const registered = new AndroidTool();
    registered.hostAdbPrefix = ['-H', connection.host, '-P', String(connection.port)];
    await registered.executeControlAction(action, { ...args, serial: connection.serial }, context);
  }

  /** Internal continuous source; authorize the registration before calling. */
  async openRegisteredVideo(
    connection: { host: string; port: number; serial: string; avdName?: string },
    signal?: AbortSignal
  ): Promise<ReadableStream<Uint8Array>> {
    await this.assertRegisteredRuntime(connection);
    const explicitPath = process.env.AGLIT_ANDROID_SCRCPY_SERVER_PATH?.trim();
    const explicitVersion = process.env.AGLIT_ANDROID_SCRCPY_SERVER_VERSION?.trim();
    const installed = !explicitPath && !explicitVersion ? installedAndroidVideoServer() : null;
    const serverPath = explicitPath || installed?.serverPath;
    const serverVersion = explicitVersion || installed?.serverVersion;
    if (!serverPath || !serverVersion || !fs.existsSync(serverPath)) {
      throw new Error(
        'Continuous Android video requires the original-host install-video-server.cjs setup or both explicit scrcpy server path and version'
      );
    }
    return Readable.toWeb(
      openAndroidVideoStream({
        ...connection,
        signal,
        adbPath: this.adbPath(),
        serverPath,
        serverVersion,
      })
    ) as ReadableStream<Uint8Array>;
  }

  /** Private runtime capture; the registered host and serial are always explicit. */
  async captureRegisteredScreen(connection: {
    host: string;
    port: number;
    serial: string;
    avdName?: string;
  }): Promise<Buffer> {
    await this.assertRegisteredRuntime(connection);
    const capture = await this.runAdb(
      [
        '-H',
        connection.host,
        '-P',
        String(connection.port),
        '-s',
        connection.serial,
        'exec-out',
        'screencap',
        '-p',
      ],
      { timeoutMs: 60000, maxBuffer: 32 * 1024 * 1024 }
    );
    if (capture.stdout.length < 8 || capture.stdout.subarray(1, 4).toString('ascii') !== 'PNG') {
      throw new Error('Registered Android capture did not return a valid PNG');
    }
    return capture.stdout;
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = normalizeAction(args.action);
    if (!action) return this.createErrorResult('Missing Android action.');

    try {
      let result: Record<string, unknown>;
      if (action === 'list' || action === 'status') {
        result = await this.executeControlAction(action, args, context);
      } else {
        if (!context?.sessionId || !context.employeeId)
          throw Error('An admitted employee session is required for Android control');
        if (action === 'install')
          throw Error('Android install requires a separately admitted lifecycle');
        const capability = action === 'screenshot' || action === 'source' || action === 'stream' ? 'screen_view' :
          action === 'type' || action === 'fill_verification_code' ? 'text_input' :
            action === 'tap' || action === 'swipe' || (action === 'press' && (args.x !== undefined || args.y !== undefined))
              ? 'pointer_input' : ['press', 'lock', 'wake', 'unlock', 'launch'].includes(action) ? 'hardware_buttons' : null;
        if (!capability) throw Error(`Unsupported Android action: ${action}`);
        const serial = this.requiredString(args.serial, 'serial');
        const admitted = await admitRegisteredDevice(context.employeeId, { androidSerial: serial }, capability);
        if (admitted.connection.transport !== 'adb') throw Error('Registered Android connection required');
        const connection = admitted.connection;
        const binding = JSON.stringify(admitted);
        const registered = new AndroidTool();
        registered.hostAdbPrefix = ['-H', connection.host, '-P', String(connection.port)];
        if (JSON.stringify(await admitRegisteredDevice(context.employeeId, { androidSerial: serial }, capability)) !== binding)
          throw Error('Registered Android ownership or routing changed');
        await registered.assertRegisteredRuntime(connection);
        if (action === 'fill_verification_code') {
          const allowed = new Set(['action', 'serial', 'source_app_id', 'source_window_id', 'allow_visible_input',
            'x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score', 'x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image']);
          if (Object.keys(args).some(key => !allowed.has(key)) || typeof args.source_window_id !== 'string' ||
              !/^[1-9][0-9]{0,15}$/.test(args.source_window_id)) throw Error('Invalid protected verification input');
          const assertCurrent = async () => {
            context.abortSignal?.throwIfAborted();
            if (JSON.stringify(await admitRegisteredDevice(context.employeeId!, { androidSerial: serial }, 'text_input')) !== binding)
              throw Error('Registered Android ownership or routing changed');
          };
          const filled = await fillRevealedAndroidVerification({
            sourceAppId: args.source_app_id, sourceWindowId: Number(args.source_window_id),
            allowVisibleInput: args.allow_visible_input, context, assertCurrent,
            readEditor: async packageName => {
              try {
                await assertCurrent();
                const [method, windows] = await Promise.all([
                  registered.runAdb(['-s', serial, 'shell', 'dumpsys', 'input_method'], {signal: context.abortSignal}),
                  registered.runAdb(['-s', serial, 'shell', 'dumpsys', 'window'], {signal: context.abortSignal}),
                ]);
                return androidVerificationEditor(method.stdout.toString('utf8'), windows.stdout.toString('utf8'), packageName);
              } catch { throw Error('verification_focused_numeric_editor_unavailable'); }
            },
            writeCode: code => registered.writeVerificationCode(serial, code, context.abortSignal),
          });
          result = { serial, ...filled };
        } else if (action === 'stream') {
          // Publish the assigned screen, not a standalone scrcpy window. The
          // existing viewer owns the authenticated video lease and its encoder
          // teardown; requesting a stream must not start an unowned process.
          const capture = await registered.executeControlAction('screenshot', { serial: connection.serial }, context);
          if (context.abortSignal?.aborted) throw Error('Android stream cancelled');
          if (JSON.stringify(await admitRegisteredDevice(context.employeeId, { androidSerial: serial }, 'screen_view')) !== binding)
            throw Error('Registered Android ownership or routing changed');
          result = capture;
        } else {
          result = await registered.executeControlAction(action, { ...args, serial: connection.serial }, context);
        }
        if (action !== 'fill_verification_code') {
          const current = await admitRegisteredDevice(context.employeeId, { deviceId: admitted.device.deviceId }, 'screen_view').catch(() => null);
          if (current && JSON.stringify(current.connection) === JSON.stringify(connection)) {
            const framePath = typeof result.sessionAssetUri === 'string' ? result.sessionAssetUri : undefined;
            const streamId = await publishRegisteredDeviceToolStream(current.device, context, framePath);
            if (streamId) result = { ...result, streamId, registeredDeviceId: current.device.deviceId, streamType: 'registered-device' };
          }
        }
      }
      const payload: Record<string, unknown> = {
        action,
        success: true,
        ...result,
      };
      const windowId = typeof payload.streamId === 'string' ? payload.streamId :
        typeof payload.serial === 'string' ? `android:${payload.serial}` : 'android:devices';
      const response = this.createSuccessResult(payload, windowId, this.successMessage(action, payload));
      if (typeof payload.streamId === 'string') {
        response._meta = { ...response._meta, streamId: payload.streamId, registeredDeviceId: payload.registeredDeviceId };
      }
      return response;
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error : String(error));
    }
  }

  private executeControlAction(action: string, args: Record<string, any>, context?: ToolExecutionContext): Promise<Record<string, unknown>> {
    return dispatchNativeDeviceAction('android', action, args, (nativeAction, nativeArgs) =>
      this.executeAction(nativeAction, nativeArgs, context));
  }

  private async executeAction(
    action: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<Record<string, unknown>> {
    if (action === 'list') {
      return { devices: await this.listDevices() };
    }

    if (action === 'status') {
      const [version, devices] = await Promise.all([this.runAdb(['version']), this.listDevices()]);
      return {
        adbVersion: version.stdout.toString('utf8').trim(),
        devices,
        connectedDeviceCount: devices.filter(device => device.state === 'device').length,
      };
    }

    const serial = await this.resolveSerial(args.serial);

    if (action === 'screenshot') {
      const capture = await this.runAdb(['-s', serial, 'exec-out', 'screencap', '-p'], {
        timeoutMs: 60000,
        maxBuffer: 32 * 1024 * 1024,
      });
      if (capture.stdout.length < 8 || capture.stdout.subarray(1, 4).toString('ascii') !== 'PNG') {
        throw new Error(
          capture.stderr.toString('utf8').trim() || 'ADB did not return a valid PNG screenshot.'
        );
      }
      const screenshotTarget = this.screenshotOutputPath(args.outputPath, context);
      if (!screenshotTarget) {
        throw new Error('outputPath is required when no visible agent session is available.');
      }
      fs.mkdirSync(path.dirname(screenshotTarget.outputPath), { recursive: true });
      fs.writeFileSync(screenshotTarget.outputPath, capture.stdout);
      return {
        serial,
        outputPath: screenshotTarget.outputPath,
        sessionAssetUri: screenshotTarget.sessionAssetUri,
        screenshotPath: screenshotTarget.sessionAssetUri,
        byteLength: capture.stdout.length,
        backend: 'adb-screencap',
      };
    }

    if (action === 'stream') {
      const maxFps = this.boundedInteger(args.maxFps, DEFAULT_STREAM_MAX_FPS, 1, 30);
      const maxSize = this.boundedInteger(args.maxSize, DEFAULT_STREAM_MAX_SIZE, 320, 1920);
      return { serial, ...(await this.startScrcpy(serial, maxFps, maxSize)) };
    }

    if (action === 'install') {
      const appPath = this.requiredString(args.appPath, 'appPath');
      if (!fs.existsSync(appPath) || !fs.statSync(appPath).isFile()) {
        throw new Error(`APK does not exist: ${appPath}`);
      }
      const result = await this.runAdb(
        ['-s', serial, 'install', ...(args.replace === false ? [] : ['-r']), appPath],
        { timeoutMs: 180000, maxBuffer: 8 * 1024 * 1024 }
      );
      return { serial, installed: true, output: result.stdout.toString('utf8').trim() };
    }

    if (action === 'launch') {
      const packageName = this.requiredString(args.packageName, 'packageName');
      let command: string[];
      if (typeof args.url === 'string' && args.url.trim()) {
        command = [
          'shell',
          'am',
          'start',
          '-W',
          '-a',
          'android.intent.action.VIEW',
          '-d',
          args.url.trim(),
          '-p',
          packageName,
        ];
      } else if (typeof args.activity === 'string' && args.activity.trim()) {
        command = ['shell', 'am', 'start', '-W', '-n', args.activity.trim()];
      } else {
        const resolved = await this.runAdb([
          '-s',
          serial,
          'shell',
          'cmd',
          'package',
          'resolve-activity',
          '--brief',
          '-a',
          'android.intent.action.MAIN',
          '-c',
          'android.intent.category.LAUNCHER',
          packageName,
        ]);
        const component = resolved.stdout.toString('utf8').trim().split(/\r?\n/).at(-1)?.trim();
        if (!component || !component.startsWith(`${packageName}/`) || /\s/.test(component)) {
          throw new Error('Android did not resolve a launcher activity for the requested package.');
        }
        command = [
          'shell',
          'am',
          'start',
          '-W',
          '-a',
          'android.intent.action.MAIN',
          '-c',
          'android.intent.category.LAUNCHER',
          '-n',
          component,
        ];
      }
      const result = await this.runAdb(['-s', serial, ...command]);
      return { serial, packageName, launched: true, output: result.stdout.toString('utf8').trim() };
    }

    if (action === 'lock') {
      await this.shellInput(serial, ['keyevent', '223']);
      return { serial, locked: true };
    }
    if (action === 'wake') {
      await this.shellInput(serial, ['keyevent', '224']);
      return { serial, awake: true };
    }
    if (action === 'unlock') {
      await this.shellInput(serial, ['keyevent', '224']);
      await this.runAdb(['-s', serial, 'shell', 'wm', 'dismiss-keyguard']);
      const passcode =
        (typeof args.passcode === 'string' && args.passcode.trim()) ||
        process.env.AGLIT_ANDROID_DEVICE_PASSCODE?.trim() ||
        '';
      if (passcode) {
        await this.shellInput(serial, ['text', this.encodeInputText(passcode)]);
        await this.shellInput(serial, ['keyevent', '66']);
      }
      return {
        serial,
        dismissRequested: true,
        credentialSubmitted: Boolean(passcode),
        note: passcode
          ? 'Submitted the configured credential and requested keyguard dismissal.'
          : 'Dismissed an unsecured keyguard. A secured device still requires its credential.',
      };
    }
    if (action === 'tap') {
      await this.shellInput(serial, [
        'tap',
        this.coordinate(args.x, 'x'),
        this.coordinate(args.y, 'y'),
      ]);
      return { serial, x: Number(args.x), y: Number(args.y) };
    }
    if (action === 'type') {
      // Text is payload, not an identifier: preserve spaces and dispatch control
      // characters as Android key events (including a standalone Enter or Tab).
      if (typeof args.text !== 'string' || args.text.length === 0) {
        throw new Error('text must be a non-empty string');
      }
      const text = args.text as string;
      for (const part of text.split(/(\r\n|[\r\n\t])/)) {
        if (!part) continue;
        if (part === '\t') await this.shellInput(serial, ['keyevent', '61']);
        else if (part === '\n' || part === '\r' || part === '\r\n') {
          await this.shellInput(serial, ['keyevent', '66']);
        } else {
          // Android's input command interprets %s as a space even inside shell
          // quotes. Send a literal '%' separately when it precedes 's'.
          for (const literal of part.split(/(%(?=s))/)) {
            if (literal) await this.shellInput(serial, ['text', this.encodeInputText(literal)]);
          }
        }
      }
      return { serial, typedLength: text.length };
    }
    if (action === 'swipe') {
      const durationMs = this.durationMs(args.duration, 300);
      await this.shellInput(serial, [
        'swipe',
        this.coordinate(args.startX, 'startX'),
        this.coordinate(args.startY, 'startY'),
        this.coordinate(args.endX, 'endX'),
        this.coordinate(args.endY, 'endY'),
        String(durationMs),
      ]);
      return { serial, durationMs };
    }
    if (action === 'press') {
      if (args.x !== undefined || args.y !== undefined) {
        const x = this.coordinate(args.x, 'x');
        const y = this.coordinate(args.y, 'y');
        const durationMs = this.durationMs(args.duration, 1250);
        await this.shellInput(serial, ['swipe', x, y, x, y, String(durationMs)]);
        return { serial, x: Number(args.x), y: Number(args.y), durationMs };
      }
      const rawButton = this.requiredString(args.button, 'button').toLowerCase();
      const keycode = ANDROID_KEYCODES[rawButton] || (/^\d+$/.test(rawButton) ? rawButton : null);
      if (!keycode) throw new Error(`Unsupported Android button: ${rawButton}`);
      const longPress = typeof args.duration === 'number' && args.duration >= 0.5;
      const count = keycode === '67' && Number.isInteger(args.repeat)
        ? Math.min(32, Math.max(1, args.repeat))
        : 1;
      await this.shellInput(serial, ['keyevent', ...(longPress ? ['--longpress'] : []),
        ...Array<string>(longPress ? 1 : count).fill(keycode)]);
      return { serial, button: rawButton, keycode: Number(keycode), longPress };
    }
    if (action === 'source') {
      const command = [
        '-s',
        serial,
        'shell',
        '-t',
        'uiautomator',
        'dump',
        ...(args.compressed === false ? [] : ['--compressed']),
        '/dev/tty',
      ];
      const result = await this.runAdb(command, { timeoutMs: 60000, maxBuffer: 16 * 1024 * 1024 });
      const raw = result.stdout.toString('utf8');
      const xmlStart = raw.indexOf('<?xml');
      if (xmlStart < 0) throw new Error(raw.trim() || 'Android UI hierarchy was empty.');
      return { serial, source: raw.slice(xmlStart).trim(), backend: 'uiautomator' };
    }

    throw new Error(`Unsupported Android action: ${action}`);
  }

  private async listDevices(): Promise<AdbDevice[]> {
    const result = await this.runAdb(['devices', '-l']);
    return parseAdbDevices(result.stdout.toString('utf8'));
  }

  private async resolveSerial(requested: unknown): Promise<string> {
    const devices = await this.listDevices();
    const candidate =
      (typeof requested === 'string' && requested.trim()) ||
      process.env.AGLIT_ANDROID_DEVICE_SERIAL?.trim() ||
      '';
    if (candidate) {
      const match = devices.find(device => device.serial === candidate);
      if (!match) throw new Error(`Requested Android device ${candidate} is not connected by ADB.`);
      if (match.state !== 'device') {
        throw new Error(`Android device ${candidate} is ${match.state}, not ready.`);
      }
      return candidate;
    }
    const ready = devices.filter(device => device.state === 'device');
    if (ready.length === 1) return ready[0].serial;
    if (ready.length === 0) throw new Error('No connected Android device is ready in ADB.');
    throw new Error('Multiple Android devices are connected; provide serial explicitly.');
  }

  private async shellInput(serial: string, args: string[]): Promise<void> {
    await this.runAdb(['-s', serial, 'shell', 'input', ...args]);
  }

  /** Sensitive text is stdin-only; no captured stdout/stderr or raw process errors. */
  private writeVerificationCode(serial: string, code: string, signal?: AbortSignal): Promise<void> {
    if (!/^[0-9]{6}$/.test(code) || signal?.aborted) return Promise.reject(Error('verification_input_cancelled'));
    return new Promise((resolve, reject) => {
      const child = spawn(this.adbPath(), [...this.resolveAdbHostPrefix(), '-s', serial, 'shell', '-T'],
        {stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true});
      let settled = false;
      const finish = (success: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (success) resolve(); else reject(Error('verification_input_unconfirmed'));
      };
      const cancel = () => { child.kill('SIGTERM'); finish(false); };
      const timer = setTimeout(cancel, 15000);
      signal?.addEventListener('abort', cancel, {once: true});
      child.once('error', () => finish(false));
      child.once('close', code => finish(code === 0));
      child.stdin.on('error', cancel);
      if (signal?.aborted) return cancel();
      child.stdin.end(`set -e\ninput keyevent 123 67 67 67 67 67 67\ninput text ${code}\n`);
    });
  }

  private async startScrcpy(
    serial: string,
    maxFps: number,
    maxSize: number
  ): Promise<Record<string, unknown>> {
    const existing = AndroidTool.streams.get(serial);
    if (existing && existing.exitCode === null && !existing.killed) {
      return {
        streamType: 'scrcpy-window',
        processId: existing.pid,
        reused: true,
        note: 'Reused the existing visible scrcpy window for this Android device.',
      };
    }

    if (existing) AndroidTool.streams.delete(serial);

    for (const [streamSerial, stream] of AndroidTool.streams) {
      if (stream.exitCode !== null || stream.killed) AndroidTool.streams.delete(streamSerial);
    }
    if (AndroidTool.streams.size >= MAX_ACTIVE_STREAMS) {
      throw new Error(
        `Android stream limit reached (${MAX_ACTIVE_STREAMS}). Close an existing scrcpy window before opening another.`
      );
    }

    const scrcpyPath = this.scrcpyPath();
    await this.runExecutable(scrcpyPath, ['--version'], { timeoutMs: 10000 });
    const child = spawn(
      scrcpyPath,
      [
        '--serial',
        serial,
        '--max-fps',
        String(maxFps),
        '--max-size',
        String(maxSize),
        '--no-audio',
        '--window-title',
        `Aglit Android ${serial}`,
      ],
      { stdio: 'ignore', windowsHide: false }
    );
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.off('spawn', onSpawn);
        child.off('error', onError);
        child.once('error', () => undefined);
        if (!child.kill()) child.once('spawn', () => child.kill());
        reject(new Error('scrcpy did not start within 5 seconds.'));
      }, SCRCPY_START_TIMEOUT_MS);
      const finish = (callback: () => void) => {
        clearTimeout(timeout);
        child.off('spawn', onSpawn);
        child.off('error', onError);
        callback();
      };
      const onSpawn = () => finish(resolve);
      const onError = (error: Error) =>
        finish(() => reject(new Error(`Failed to start scrcpy: ${error.message}`)));
      child.once('spawn', onSpawn);
      child.once('error', onError);
    });
    child.once('exit', () => {
      if (AndroidTool.streams.get(serial) === child) AndroidTool.streams.delete(serial);
    });
    child.once('error', () => {
      if (AndroidTool.streams.get(serial) === child) AndroidTool.streams.delete(serial);
    });
    AndroidTool.streams.set(serial, child);
    return {
      streamType: 'scrcpy-window',
      processId: child.pid,
      maxFps,
      maxSize,
      reused: false,
      note: 'Opened one visible, reusable scrcpy window. Use p1_computer_use to inspect the same audit surface.',
    };
  }

  private resolveAdbHostPrefix(): string[] {
    if (this.hostAdbPrefix) {
      return this.hostAdbPrefix;
    }
    const configured = process.env.AGLIT_ANDROID_ADB_HOST?.trim();
    if (configured) {
      const [host, port] = configured.split(':');
      this.hostAdbPrefix = ['-H', host, '-P', port || '5037'];
      return this.hostAdbPrefix;
    }
    const gateway = discoverGuestDefaultGateway();
    if (gateway && isTartVmnetGateway(gateway)) {
      this.hostAdbPrefix = ['-H', gateway, '-P', '5037'];
      return this.hostAdbPrefix;
    }
    this.hostAdbPrefix = [];
    return this.hostAdbPrefix;
  }

  private runAdb(
    args: string[],
    options: { timeoutMs?: number; maxBuffer?: number; signal?: AbortSignal } = {}
  ): Promise<ProcessResult> {
    const prefix = args[0] === '-H' ? [] : this.resolveAdbHostPrefix();
    return this.runExecutable(this.adbPath(), [...prefix, ...args], options);
  }

  private runExecutable(
    executable: string,
    args: string[],
    options: { timeoutMs?: number; maxBuffer?: number; signal?: AbortSignal } = {}
  ): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
      execFile(
        executable,
        args,
        {
          encoding: 'buffer',
          timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
          windowsHide: true,
          signal: options.signal,
        },
        (error, stdout, stderr) => {
          const output = {
            stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || ''),
            stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr || ''),
          };
          if (!error) return resolve(output);
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return reject(
              new Error(
                `${path.basename(executable)} not found. Install Android platform tools${path.basename(executable) === 'scrcpy' ? ' and scrcpy' : ''}.`
              )
            );
          }
          const details = [
            output.stderr.toString('utf8').trim(),
            output.stdout.toString('utf8').trim(),
            error.message,
          ].filter(Boolean);
          reject(new Error(details.join(' | ') || `${path.basename(executable)} failed.`));
        }
      );
    });
  }

  private adbPath(): string {
    return this.androidExecutablePath('adb');
  }

  private scrcpyPath(): string {
    return this.androidExecutablePath('scrcpy');
  }

  private androidExecutablePath(tool: 'adb' | 'scrcpy'): string {
    const executable = process.platform === 'win32' ? `${tool}.exe` : tool;
    const configuredPath =
      tool === 'adb'
        ? process.env.AGLIT_ANDROID_ADB_PATH?.trim()
        : process.env.AGLIT_ANDROID_SCRCPY_PATH?.trim();
    if (configuredPath) return path.resolve(configuredPath);

    const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT].filter(
      (value): value is string => typeof value === 'string' && value.trim().length > 0
    );
    const candidates =
      tool === 'adb' ? roots.map(root => path.join(root, 'platform-tools', executable)) : [];
    const home = os.homedir();

    if (process.platform === 'darwin') {
      if (tool === 'adb') {
        candidates.push(path.join(home, 'Library', 'Android', 'sdk', 'platform-tools', executable));
      }
      candidates.push(
        path.join('/opt/homebrew/bin', executable),
        path.join('/usr/local/bin', executable)
      );
    } else if (process.platform === 'win32') {
      if (tool === 'adb') {
        candidates.push(
          path.join(
            process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
            'Android',
            'Sdk',
            'platform-tools',
            executable
          )
        );
      }
      candidates.push(path.join(home, 'scoop', 'shims', executable));
    } else {
      if (tool === 'adb') {
        candidates.push(path.join(home, 'Android', 'Sdk', 'platform-tools', executable));
      }
      candidates.push(path.join('/usr/local/bin', executable), path.join('/usr/bin', executable));
    }

    const discovered = candidates.find(candidate => fs.existsSync(candidate));
    if (discovered) return discovered;
    return executable;
  }

  private screenshotOutputPath(
    value: unknown,
    context?: ToolExecutionContext
  ): { outputPath: string; sessionAssetUri?: string } | null {
    if (typeof value === 'string' && value.trim())
      return { outputPath: path.resolve(value.trim()) };
    const sessionId = typeof context?.sessionId === 'string' ? context.sessionId.trim() : '';
    const employeeId = typeof context?.employeeId === 'string' ? context.employeeId.trim() : '';
    if (!sessionId || sessionId === 'hidden' || !employeeId) return null;
    const safeEmployeeId = sanitizePathPart(employeeId);
    const safeSessionId = sanitizePathPart(sessionId);
    const fileName = `android-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
    return {
      outputPath: employeeStoragePath(defaultUserDataPath(), safeEmployeeId, 'sessions', safeSessionId, 'android', fileName),
      sessionAssetUri:
        `/session-assets/${encodeURIComponent(safeEmployeeId)}/${encodeURIComponent(safeSessionId)}` +
        `/android/${encodeURIComponent(fileName)}`,
    };
  }

  private requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} is required`);
    return value.trim();
  }

  private coordinate(value: unknown, field: string): string {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`${field} must be a non-negative number`);
    }
    return String(Math.round(value));
  }

  private durationMs(value: unknown, fallback: number): number {
    if (value === undefined) return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error('duration must be a non-negative number of seconds');
    }
    return Math.min(60000, Math.round(value * 1000));
  }

  private boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
    return Math.max(
      min,
      Math.min(
        max,
        typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback
      )
    );
  }

  private encodeInputText(value: string): string {
    // This argument crosses the Android POSIX shell, regardless of the host OS.
    // Quote the entire payload so backslashes cannot unescape shell operators.
    return "'" + value.replace(/ /g, '%s').replace(/'/g, "'\\''") + "'";
  }

  private successMessage(action: string, payload: Record<string, unknown>): string {
    if (action === 'list' || action === 'status') {
      const count = Array.isArray(payload.devices) ? payload.devices.length : 0;
      return `Android ${action} completed. ${count} device${count === 1 ? '' : 's'} available.`;
    }
    if (action === 'screenshot') {
      const uri =
        typeof payload.sessionAssetUri === 'string' ? payload.sessionAssetUri : payload.outputPath;
      return `Android screenshot captured at ${uri}.`;
    }
    if (action === 'stream') return `Android registered-device stream ready in this chat.`;
    return `Android ${action} completed.`;
  }
}

export { parseAdbDevices };
