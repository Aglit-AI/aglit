import { exec, spawn } from 'child_process';
import type { ExecOptions } from 'child_process';
import { promisify } from 'util';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';

import { DesktopService } from '../desktop/desktop-service';
import {
  ANDROID_EMULATOR_BUNDLE_ID,
  DEFAULT_IOS_DEVICE_FALLBACKS,
  DEFAULT_LOG_DURATION_SECONDS,
  IOS_SIMULATOR_BUNDLE_ID,
  IPHONE_MIRRORING_APP_NAME,
  IPHONE_MIRRORING_BUNDLE_ID,
} from './constants';
import type { AutomationStepResult, MobilePlatform, MobileScriptStep, SimulatorInfo } from './types';

const execAsync = promisify(exec);

interface IOSDeviceRecord {
  availabilityError?: string | null;
  hasObservedBoot?: boolean;
  isAvailable: boolean;
  lastBootedAt?: string | null;
  name: string;
  state: string;
  udid: string;
}

interface IOSDeviceJSON {
  devices: Record<string, IOSDeviceRecord[]>;
}

export class MobileService {
  constructor(private readonly desktopService: DesktopService) {}

  private async runCommand(
    command: string,
    options: ExecOptions & { suppressErrorLog?: boolean } = {}
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = await execAsync(command, options);
      const stdoutText =
        typeof stdout === 'string' ? stdout : stdout ? stdout.toString('utf8') : '';
      const stderrText =
        typeof stderr === 'string' ? stderr : stderr ? stderr.toString('utf8') : '';
      return { stdout: stdoutText, stderr: stderrText };
    } catch (error: any) {
      if (!options.suppressErrorLog) {
        console.warn('⚠️ [MobileService] Command failed:', { command, error: error?.message || error });
      }
      throw error;
    }
  }

  private async ensureCommandExists(command: string, installHint: string): Promise<void> {
    try {
      await execAsync(`command -v ${command}`);
    } catch {
      throw new Error(
        `${command} command not found. ${installHint}`
      );
    }
  }

  private async loadIOSDevices(): Promise<Array<{ device: IOSDeviceRecord; runtime: string }>> {
    await this.ensureCommandExists(
      'xcrun',
      'Install Xcode command line tools (xcode-select --install) to interact with iOS simulators.'
    );

    const { stdout } = await this.runCommand('xcrun simctl list devices --json', {
      maxBuffer: 5 * 1024 * 1024,
    });

    const parsed = JSON.parse(stdout) as IOSDeviceJSON;
    const devices: Array<{ device: IOSDeviceRecord; runtime: string }> = [];

    for (const runtime of Object.keys(parsed.devices || {})) {
      for (const device of parsed.devices[runtime] ?? []) {
        if (!device.isAvailable) {
          continue;
        }
        devices.push({ device, runtime });
      }
    }

    return devices;
  }

  async ensureIOSSimulator(options: {
    deviceName?: string;
    osVersion?: string;
    eraseBeforeBoot?: boolean;
    waitForBoot?: boolean;
    timeoutMs?: number;
  }): Promise<SimulatorInfo> {
    this.desktopService.checkMacOS();

    const allDevices = await this.loadIOSDevices();
    if (allDevices.length === 0) {
      throw new Error('No iOS simulators are available. Launch Xcode once to install default simulators.');
    }

    const candidates = this.filterIOSDevices(allDevices, options.deviceName, options.osVersion);
    if (candidates.length === 0) {
      throw new Error(
        `No matching simulator found for ${options.deviceName ?? 'default device'}. ` +
          'Use Xcode → Settings → Platforms to install additional runtimes.'
      );
    }

    const target = candidates[0];
    const udid = target.device.udid;

    if (options.eraseBeforeBoot) {
      await this.runCommand(`xcrun simctl shutdown ${udid}`, { suppressErrorLog: true });
      await this.runCommand(`xcrun simctl erase ${udid}`);
    }

    if (target.device.state !== 'Booted') {
      await this.runCommand(`xcrun simctl boot ${udid}`, { suppressErrorLog: true });
    }

    const waitForBoot = options.waitForBoot ?? true;
    if (waitForBoot) {
      const timeout = options.timeoutMs ?? 120_000;
      await this.runCommand(`xcrun simctl bootstatus ${udid} -b`, {
        timeout,
        suppressErrorLog: true,
      });
    }

    await this.runCommand(`open -a Simulator --args -CurrentDeviceUDID ${udid}`, {
      suppressErrorLog: true,
    });

    const runtime = target.runtime ?? 'iOS';

    return {
      udid,
      name: target.device.name,
      runtime,
      state: 'Booted',
      platform: 'ios',
    };
  }

  private filterIOSDevices(
    devices: Array<{ device: IOSDeviceRecord; runtime: string }>,
    deviceName?: string,
    osVersion?: string
  ): Array<{ device: IOSDeviceRecord; runtime: string }> {
    const normalizedName = deviceName?.toLowerCase().trim();
    const normalizedVersion = osVersion?.toLowerCase().trim();

    const candidates = devices.filter(device => {
      const record = device.device;

      if (record.availabilityError) {
        return false;
      }

      if (normalizedName && record.name.toLowerCase() !== normalizedName) {
        return false;
      }

      if (
        normalizedVersion &&
        !record.name.toLowerCase().includes(normalizedVersion) &&
        !device.runtime.toLowerCase().includes(normalizedVersion)
      ) {
        return false;
      }

      return true;
    });

    if (candidates.length > 0) {
      return candidates;
    }

    for (const fallback of DEFAULT_IOS_DEVICE_FALLBACKS) {
      const match = devices.find(device => device.device.name === fallback);
      if (match) {
        return [match];
      }
    }

    return [devices[0]];
  }

  async launchIOSApp(
    bundleId: string,
    options: { udid?: string; waitForDebugger?: boolean } = {}
  ): Promise<void> {
    const target = options.udid ?? 'booted';
    const args = ['xcrun', 'simctl', 'launch'];
    if (options.waitForDebugger) {
      args.push('--wait-for-debugger');
    }
    args.push(target, bundleId);

    await this.runCommand(args.join(' '), { suppressErrorLog: true });
  }

  async tapIOS(
    x: number,
    y: number,
    options: { udid?: string; gesture?: 'tap' | 'doubleTap' | 'twoFingerTap' } = {}
  ): Promise<void> {
    const target = options.udid ?? 'booted';
    const gesture = options.gesture ?? 'tap';
    const command = `xcrun simctl ui ${target} ${gesture} ${Math.round(x)} ${Math.round(y)}`;
    await this.runCommand(command);
  }

  async swipeIOS(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    options: { udid?: string; durationMs?: number } = {}
  ): Promise<void> {
    const target = options.udid ?? 'booted';
    const duration = Math.max(0.05, (options.durationMs ?? 500) / 1000);
    const command = `xcrun simctl ui ${target} swipe ${Math.round(fromX)} ${Math.round(
      fromY
    )} ${Math.round(toX)} ${Math.round(toY)} ${duration.toFixed(2)}`;
    await this.runCommand(command);
  }

  async typeIOS(
    text: string,
    options: { udid?: string; pressReturn?: boolean } = {}
  ): Promise<void> {
    const target = options.udid ?? 'booted';
    const escaped = text.replace(/"/g, '\\"');
    await this.runCommand(`xcrun simctl io ${target} keyboard text "${escaped}"`);
    if (options.pressReturn) {
      await this.runCommand(`xcrun simctl io ${target} keyboard key return`);
    }
  }

  async captureIOSScreenshot(
    options: { udid?: string; format?: 'png' | 'jpg'; label?: string }
  ): Promise<{ filePath: string; format: 'png' | 'jpg'; fileUri: string }> {
    const target = options.udid ?? 'booted';
    const format = options.format ?? 'png';
    const filename = `ios-sim-${Date.now()}.${format}`;
    const destination = path.join(os.tmpdir(), filename);

    const typeFlag = format === 'jpg' ? '--type=jpeg' : '--type=png';
    await this.runCommand(
      `xcrun simctl io ${target} screenshot ${typeFlag} "${destination}"`
    );

    return {
      filePath: destination,
      format,
      fileUri: pathToFileURL(destination).toString(),
    };
  }

  async fetchIOSLogs(options: {
    udid?: string;
    lastSeconds?: number;
    predicate?: string;
    process?: string;
    limit?: number;
  }): Promise<string> {
    const target = options.udid ?? 'booted';
    const duration = options.lastSeconds ?? DEFAULT_LOG_DURATION_SECONDS;
    const args = [
      'xcrun',
      'simctl',
      'spawn',
      target,
      'log',
      'show',
      '--style',
      'compact',
      '--last',
      `${Math.max(1, duration)}s`,
    ];

    if (options.predicate) {
      args.push('--predicate', `"${options.predicate.replace(/"/g, '\\"')}"`);
    } else if (options.process) {
      args.push('--predicate', `"process == \\"${options.process}\\""`);
    }

    const { stdout } = await this.runCommand(args.join(' '), {
      maxBuffer: 10 * 1024 * 1024,
      suppressErrorLog: true,
    });

    const lines = stdout.trim().split('\n').filter(Boolean);
    if (options.limit && options.limit > 0 && lines.length > options.limit) {
      return lines.slice(-options.limit).join('\n');
    }

    return lines.join('\n');
  }

  // --- Android helpers ----------------------------------------------------

  private async ensureAdb(): Promise<void> {
    await this.ensureCommandExists(
      'adb',
      'Install Android platform tools (https://developer.android.com/tools/releases/platform-tools) and ensure `adb` is on your PATH.'
    );
  }

  private async ensureEmulatorBinary(): Promise<string> {
    const envPaths = [
      process.env.ANDROID_HOME,
      process.env.ANDROID_SDK_ROOT,
      process.env.ANDROID_SDK_HOME,
    ]
      .filter(Boolean)
      .map(base => path.join(base as string, 'emulator', 'emulator'));

    for (const candidate of envPaths) {
      if (!candidate) {
        continue;
      }
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    try {
      const { stdout } = await execAsync('which emulator');
      const resolved = stdout.trim();
      if (resolved) {
        return resolved;
      }
    } catch {
      // ignore
    }

    throw new Error(
      'Unable to locate the Android emulator binary. Install Android Studio or set ANDROID_HOME to a valid SDK.'
    );
  }

  private async listAndroidVirtualDevices(): Promise<string[]> {
    try {
      const { stdout } = await this.runCommand('emulator -list-avds', {
        suppressErrorLog: true,
      });
      return stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);
    } catch (error: any) {
      console.warn('⚠️ [MobileService] Unable to list Android AVDs:', error?.message || error);
      return [];
    }
  }

  private async listAndroidDevices(): Promise<string[]> {
    await this.ensureAdb();
    const { stdout } = await this.runCommand('adb devices', {
      suppressErrorLog: true,
    });

    const lines = stdout.split('\n').slice(1); // skip header
    return lines
      .map(line => line.trim())
      .filter(line => line.length > 0)
      .map(line => line.split('\t')[0]);
  }

  async ensureAndroidEmulator(options: {
    avdName?: string;
    coldBoot?: boolean;
    waitForBoot?: boolean;
    timeoutMs?: number;
  }): Promise<SimulatorInfo> {
    await this.desktopService.checkMacOS();
    await this.ensureAdb();

    const runningDevices = await this.listAndroidDevices();
    if (runningDevices.length > 0) {
      return {
        udid: runningDevices[0],
        name: runningDevices[0],
        runtime: 'Android',
        state: 'Booted',
        platform: 'android',
      };
    }

    const availableAvds = await this.listAndroidVirtualDevices();
    if (availableAvds.length === 0) {
      throw new Error(
        'No Android Virtual Devices found. Create an AVD with Android Studio or the `avdmanager` CLI.'
      );
    }

    const targetAvd = options.avdName ?? availableAvds[0];
    const emulatorBinary = await this.ensureEmulatorBinary();
    const args = [`@${targetAvd}`];
    if (options.coldBoot) {
      args.push('-no-snapshot-load', '-wipe-data');
    }

    const child = spawn(emulatorBinary, args, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    const waitForBoot = options.waitForBoot ?? true;
    if (waitForBoot) {
      const timeout = options.timeoutMs ?? 180_000;
      const start = Date.now();
      const pollInterval = 4000;

      while (Date.now() - start < timeout) {
        const devices = await this.listAndroidDevices();
        if (devices.length > 0) {
          return {
            udid: devices[0],
            name: targetAvd,
            runtime: 'Android',
            state: 'Booted',
            platform: 'android',
          };
        }
        await new Promise(resolve => setTimeout(resolve, pollInterval));
      }

      throw new Error(
        `Android emulator ${targetAvd} did not finish booting within ${timeout / 1000}s.`
      );
    }

    return {
      udid: targetAvd,
      name: targetAvd,
      runtime: 'Android',
      state: 'Starting',
      platform: 'android',
    };
  }

  private async resolveAndroidTargetSerial(preferred?: string): Promise<string> {
    const devices = await this.listAndroidDevices();
    if (devices.length === 0) {
      throw new Error('No Android emulators or devices are connected.');
    }

    if (preferred && devices.includes(preferred)) {
      return preferred;
    }

    return devices[0];
  }

  async launchAndroidApp(bundleId: string, options: { serial?: string }): Promise<void> {
    const serial = await this.resolveAndroidTargetSerial(options.serial);
    const safeBundle = bundleId.trim();
    if (!safeBundle) {
      throw new Error('Android bundle/package name is required.');
    }

    await this.runCommand(`adb -s ${serial} shell monkey -p ${safeBundle} -c android.intent.category.LAUNCHER 1`, {
      suppressErrorLog: true,
    });
  }

  async tapAndroid(x: number, y: number, options: { serial?: string }): Promise<void> {
    const serial = await this.resolveAndroidTargetSerial(options.serial);
    await this.runCommand(`adb -s ${serial} shell input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  async swipeAndroid(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    options: { serial?: string; durationMs?: number } = {}
  ): Promise<void> {
    const serial = await this.resolveAndroidTargetSerial(options.serial);
    const duration = Math.max(1, Math.round(options.durationMs ?? 500));
    await this.runCommand(
      `adb -s ${serial} shell input swipe ${Math.round(fromX)} ${Math.round(fromY)} ${Math.round(
        toX
      )} ${Math.round(toY)} ${duration}`
    );
  }

  async typeAndroid(
    text: string,
    options: { serial?: string; pressEnter?: boolean } = {}
  ): Promise<void> {
    const serial = await this.resolveAndroidTargetSerial(options.serial);
    const encoded = text
      .replace(/%/g, '%25')
      .replace(/ /g, '%s')
      .replace(/"/g, '\\"')
      .replace(/[&|;]/g, '');

    await this.runCommand(`adb -s ${serial} shell input text "${encoded}"`);
    if (options.pressEnter) {
      await this.runCommand(`adb -s ${serial} shell input keyevent KEYCODE_ENTER`);
    }
  }

  async captureAndroidScreenshot(
    options: { serial?: string; format?: 'png' | 'jpg' }
  ): Promise<{ filePath: string; format: 'png' | 'jpg'; fileUri: string }> {
    const serial = await this.resolveAndroidTargetSerial(options.serial);
    const format = options.format ?? 'png';
    const filename = `android-emulator-${Date.now()}.${format}`;
    const destination = path.join(os.tmpdir(), filename);

    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(destination);
      const child = spawn('adb', ['-s', serial, 'exec-out', 'screencap', '-p']);
      child.stdout.pipe(output);
      child.on('error', reject);
      child.on('exit', code => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`adb screencap exited with code ${code}`));
        }
      });
    });

    return {
      filePath: destination,
      format,
      fileUri: pathToFileURL(destination).toString(),
    };
  }

  async fetchAndroidLogs(options: {
    serial?: string;
    process?: string;
    limit?: number;
  }): Promise<string> {
    const serial = await this.resolveAndroidTargetSerial(options.serial);
    const baseCommand = options.process
      ? `adb -s ${serial} logcat -d --pid=$(adb -s ${serial} shell pidof ${options.process})`
      : `adb -s ${serial} logcat -d`;

    const { stdout } = await this.runCommand(baseCommand, {
      maxBuffer: 10 * 1024 * 1024,
      suppressErrorLog: true,
    });

    const lines = stdout.trim().split('\n').filter(Boolean);
    if (options.limit && options.limit > 0 && lines.length > options.limit) {
      return lines.slice(-options.limit).join('\n');
    }

    return lines.join('\n');
  }

  // --- Cross-platform helpers ---------------------------------------------

  async captureScreenshot(options: {
    platform: MobilePlatform;
    udidOrSerial?: string;
    format?: 'png' | 'jpg';
    label?: string;
  }): Promise<{ filePath: string; format: 'png' | 'jpg'; fileUri: string; platform: MobilePlatform }> {
    if (options.platform === 'ios') {
      const result = await this.captureIOSScreenshot({
        udid: options.udidOrSerial,
        format: options.format,
        label: options.label,
      });
      return { ...result, platform: 'ios' };
    }

    const result = await this.captureAndroidScreenshot({
      serial: options.udidOrSerial,
      format: options.format,
    });
    return { ...result, platform: 'android' };
  }

  async fetchLogs(options: {
    platform: MobilePlatform;
    udidOrSerial?: string;
    lastSeconds?: number;
    predicate?: string;
    process?: string;
    limit?: number;
  }): Promise<string> {
    if (options.platform === 'ios') {
      return this.fetchIOSLogs({
        udid: options.udidOrSerial,
        lastSeconds: options.lastSeconds,
        predicate: options.predicate,
        process: options.process,
        limit: options.limit,
      });
    }

    return this.fetchAndroidLogs({
      serial: options.udidOrSerial,
      process: options.process,
      limit: options.limit,
    });
  }

  async runAutomationScript(options: {
    platform: MobilePlatform;
    steps: MobileScriptStep[];
    udidOrSerial?: string;
    context?: {
      recordAsset: (info: {
        filePath: string;
        filename: string;
        platform: MobilePlatform;
        format: 'png' | 'jpg';
        label?: string;
      }) => Promise<{ fileUri: string; sessionAssetUri?: string; sharedPath?: string }>;
    };
  }): Promise<{ stepResults: AutomationStepResult[] }> {
    const results: AutomationStepResult[] = [];

    for (const [index, step] of options.steps.entries()) {
      try {
        if (step.action === 'launchApp') {
          if (options.platform === 'ios') {
            await this.launchIOSApp(step.bundleId, { udid: step.udid || options.udidOrSerial });
          } else {
            await this.launchAndroidApp(step.bundleId, { serial: step.udid || options.udidOrSerial });
          }
          results.push({ stepIndex: index, action: 'launchApp', status: 'success' });
        } else if (step.action === 'tap') {
          if (options.platform === 'ios') {
            await this.tapIOS(step.x, step.y, { udid: step.udid || options.udidOrSerial });
          } else {
            await this.tapAndroid(step.x, step.y, { serial: step.udid || options.udidOrSerial });
          }
          results.push({ stepIndex: index, action: 'tap', status: 'success' });
        } else if (step.action === 'type') {
          if (options.platform === 'ios') {
            await this.typeIOS(step.text, {
              udid: step.udid || options.udidOrSerial,
              pressReturn: step.pressReturn,
            });
          } else {
            await this.typeAndroid(step.text, {
              serial: step.udid || options.udidOrSerial,
              pressEnter: step.pressReturn,
            });
          }
          results.push({ stepIndex: index, action: 'type', status: 'success' });
        } else if (step.action === 'swipe') {
          if (options.platform === 'ios') {
            await this.swipeIOS(step.fromX, step.fromY, step.toX, step.toY, {
              udid: step.udid || options.udidOrSerial,
              durationMs: step.durationMs,
            });
          } else {
            await this.swipeAndroid(step.fromX, step.fromY, step.toX, step.toY, {
              serial: step.udid || options.udidOrSerial,
              durationMs: step.durationMs,
            });
          }
          results.push({ stepIndex: index, action: 'swipe', status: 'success' });
        } else if (step.action === 'wait') {
          const duration = Math.max(0, Math.floor(step.milliseconds));
          if (duration > 0) {
            await new Promise(resolve => setTimeout(resolve, duration));
          }
          results.push({
            stepIndex: index,
            action: 'wait',
            status: 'success',
            metadata: { waitedMs: duration, note: step.note },
          });
        } else if (step.action === 'screenshot') {
          const capture = await this.captureScreenshot({
            platform: options.platform,
            udidOrSerial: step.udid || options.udidOrSerial,
            format: step.format,
            label: step.label,
          });

          let assetMetadata: Record<string, any> | undefined;
          if (options.context?.recordAsset) {
            const filename = path.basename(capture.filePath);
            const assetInfo = await options.context.recordAsset({
              filePath: capture.filePath,
              filename,
              format: capture.format,
              platform: options.platform,
              label: step.label,
            });
            assetMetadata = assetInfo;
          }

          results.push({
            stepIndex: index,
            action: 'screenshot',
            status: 'success',
            metadata: {
              platform: options.platform,
              format: capture.format,
              fileUri: capture.fileUri,
              ...assetMetadata,
            },
          });
        } else if (step.action === 'logs') {
          const logs = await this.fetchLogs({
            platform: options.platform,
            udidOrSerial: step.udid || options.udidOrSerial,
            lastSeconds: step.lastSeconds,
            predicate: step.predicate,
            process: step.process,
            limit: step.limit,
          });
          results.push({
            stepIndex: index,
            action: 'logs',
            status: 'success',
            metadata: { truncated: step.limit, length: logs.split('\n').length },
            details: logs,
          });
        } else {
          results.push({
            stepIndex: index,
            action: (step as any).action ?? 'unknown',
            status: 'skipped',
            details: 'Unsupported action',
          });
        }
      } catch (error: any) {
        results.push({
          stepIndex: index,
          action: (step as any).action ?? 'unknown',
          status: 'error',
          details: error?.message || String(error),
        });
      }
    }

    return { stepResults: results };
  }

  resolveBundleIdForPlatform(platform: MobilePlatform): string {
    return platform === 'ios' ? IOS_SIMULATOR_BUNDLE_ID : ANDROID_EMULATOR_BUNDLE_ID;
  }

  async openIPhoneMirroringApp(options: {
    waitForWindow?: boolean;
    timeoutMs?: number;
  } = {}): Promise<{ bundleId: string; appName: string; windowCount: number }> {
    this.desktopService.checkMacOS();

    await this.runCommand(`open -b "${IPHONE_MIRRORING_BUNDLE_ID}"`, {
      suppressErrorLog: true,
    });

    await this.runCommand(
      `osascript -e 'tell application "${IPHONE_MIRRORING_APP_NAME}" to activate'`,
      {
        suppressErrorLog: true,
      }
    ).catch(() => {
      // Focus best-effort; ignore failures
    });

    const waitForWindow = options.waitForWindow ?? true;
    let windows = await this.desktopService.getWindows(IPHONE_MIRRORING_BUNDLE_ID);

    if (waitForWindow) {
      const timeout = options.timeoutMs ?? 20_000;
      const start = Date.now();
      while (windows.length === 0 && Date.now() - start < timeout) {
        await new Promise(resolve => setTimeout(resolve, 400));
        windows = await this.desktopService.getWindows(IPHONE_MIRRORING_BUNDLE_ID);
      }
    }

    return {
      bundleId: IPHONE_MIRRORING_BUNDLE_ID,
      appName: IPHONE_MIRRORING_APP_NAME,
      windowCount: windows.length,
    };
  }
}
