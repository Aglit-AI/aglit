import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { spawnSync } from 'child_process';

import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { rewriteTartGuestBridgeUrl } from '../../common/tart-guest-gateway';
import registeredDeviceCatalog from '../../../../../../../../public-api/src/worker/registered-device-catalog.json';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import {
  buildHostIphoneVideoUrl,
  hostIphoneVideoOperation,
} from '@aglit-ai/types/generated/host-ios-bridge-client';
import { registerIphoneToolStream } from '../../../../devices/iphone-tool-stream';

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
  configuredDevices?: BridgeDevice[];
  deviceDiagnostics?: unknown;
  pngBase64?: string;
  outputPath?: string;
  [key: string]: unknown;
};

const DEFAULT_IOS_BUNDLE_ID = 'ai.aglit.mobile';
const DEFAULT_STREAM_FPS = 2;
// Physical-device WDA setup can legitimately spend tens of seconds mounting the
// developer image and starting XCTest. Keep the HTTP request alive long enough
// for that single low-level action; callers still receive the normal soft-timeout
// execution id and must wait before issuing another device action.
const DEFAULT_REQUEST_TIMEOUT_MS = 120000;
const STATUS_REQUEST_TIMEOUT_MS = 30000;
const WATCH_REQUEST_TIMEOUT_MS = 120000;
const ACTION_PROOF_TIMEOUT_MS = 10000;
// Interactive calls must fail promptly if XCTest/WDA becomes unhealthy. A wedged
// accessibility request should never occupy the small dev VM for two minutes.
const INTERACTIVE_REQUEST_TIMEOUT_MS = 30000;
const DEV_CLIENT_VERIFY_ATTEMPTS = 8;
const DEV_CLIENT_VERIFY_INTERVAL_MS = 1000;

const normalizeBridgeUrl = (value: unknown): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(
      'No host iOS bridge is configured for this managed device. Provide bridge_url or configure an exact deviceId registry entry.'
    );
  }
  return value.trim().replace(/\/$/, '');
};

const getBridgeToken = (): string => process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '';

const normalizeAction = (value: unknown): string => {
  const action = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return action.replace(/-/g, '_');
};

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const fileSha256 = (filePath: string): string | null => {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
};

const appendQueryParam = (url: string, key: string, value: string): string => {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set(key, value);
    return parsed.toString();
  } catch {
    return url;
  }
};

const prepareDevClientUrl = (url: string): string => {
  let prepared = appendQueryParam(url, 'disableOnboarding', '1');
  prepared = appendQueryParam(prepared, 'lazy', 'false');
  return prepared;
};

const sanitizePathPart = (value: string): string => value.replace(/[^a-zA-Z0-9._-]/g, '-');

const defaultUserDataPath = (): string =>
  process.env.AGLIT_USER_DATA_PATH ||
  path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI');

export class IphoneTool extends BaseTool {
  get id(): string {
    return 'p1_iphone';
  }

  get categories(): string[] {
    return ['Device', 'Mobile', 'iPhone'];
  }

  async executeRegisteredAction(
    action: string,
    args: Record<string, unknown>,
    connection: { bridgeUrl: string; udid: string },
    context?: ToolExecutionContext
  ): Promise<void> {
    const result = await this.executeAction(
      action,
      { ...args, udid: connection.udid },
      rewriteTartGuestBridgeUrl(normalizeBridgeUrl(connection.bridgeUrl)),
      context
    );
    if (result.ok === false || result.success === false || result.error) {
      throw new Error('Registered iPhone input was rejected');
    }
  }

  /** Continuous native video for an already authorized registration. */
  async openRegisteredVideo(
    connection: { udid: string; bridgeUrl: string },
    signal: AbortSignal
  ): Promise<ReadableStream<Uint8Array>> {
    const bridgeUrl = rewriteTartGuestBridgeUrl(normalizeBridgeUrl(connection.bridgeUrl));
    const url = buildHostIphoneVideoUrl(bridgeUrl, connection.udid);
    const token = getBridgeToken();
    const startup = new AbortController();
    const timeout = setTimeout(() => startup.abort(), STATUS_REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.any([signal, startup.signal]),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`Registered iPhone video unavailable (HTTP ${response.status})`);
      }
      if (
        response.headers.get('content-type')?.split(';')[0].trim() !==
        hostIphoneVideoOperation.contentType
      ) {
        await response.body.cancel();
        throw new Error('Registered iPhone video returned an unexpected stream format');
      }
      // Body cancellation and the owning signaling lease signal both close the
      // host reader. No frame polling, cached PNG fallback, or target inference.
      return response.body;
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Private runtime capture for an already authorized registered target. No fallback device selection. */
  async captureRegisteredScreen(connection: { bridgeUrl: string; udid: string }): Promise<Buffer> {
    const payload = await this.request(
      rewriteTartGuestBridgeUrl(normalizeBridgeUrl(connection.bridgeUrl)),
      'POST',
      '/screenshot',
      { udid: connection.udid, allowWda: false, systemUi: false },
      { timeoutMs: WATCH_REQUEST_TIMEOUT_MS }
    );
    if (payload.ok === false || typeof payload.pngBase64 !== 'string') {
      throw new Error('Registered iPhone capture did not return a frame');
    }
    const frame = Buffer.from(payload.pngBase64, 'base64');
    if (frame.length < 8 || frame.subarray(1, 4).toString('ascii') !== 'PNG') {
      throw new Error('Registered iPhone capture returned an invalid PNG');
    }
    return frame;
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = normalizeAction(args.action);
    if (!action) {
      return this.createErrorResult('Missing iPhone action.');
    }

    try {
      const bridgeUrl = this.resolveBridgeUrl(
        action === 'set_orientation' ? args.bridge_url : args.bridgeUrl
      );
      const hasDeviceTarget = !['status', 'list', 'diagnose'].includes(action);
      const udid = hasDeviceTarget ? await this.resolveUdid(bridgeUrl, args.udid) : undefined;
      const target = udid ? { udid, bridgeUrl } : null;
      if (target) await registerIphoneToolStream(target, context);
      const result = await this.executeAction(
        action,
        udid ? { ...args, udid } : args,
        bridgeUrl,
        context,
        udid
      );
      const success = result.ok !== false && result.success !== false && !result.error;
      // Persist one passive frame for visual controls. Proof failure must never
      // replay input or turn an already successful native action into a failure.
      if (
        success &&
        target &&
        !result.sessionAssetUri &&
        !result.outputPath &&
        [
          'tap',
          'type',
          'swipe',
          'press',
          'set_value',
          'launch',
          'launch_dev_client',
          'set_orientation',
          'lock',
          'wake',
          'unlock',
        ].includes(action) &&
        context?.agentId &&
        context.sessionId &&
        context.sessionId !== 'hidden' &&
        context.persistExecution !== false &&
        !context.abortSignal?.aborted
      ) {
        try {
          const proof = await this.captureScreenshot(
            bridgeUrl,
            target.udid,
            undefined,
            context,
            ACTION_PROOF_TIMEOUT_MS
          );
          if (proof.ok !== false && typeof proof.sessionAssetUri === 'string') {
            result.outputPath = proof.outputPath;
            result.sessionAssetUri = proof.sessionAssetUri;
          }
        } catch {
          console.warn('[IphoneTool] Passive action proof unavailable');
        }
      }
      const payload = {
        action,
        success,
        bridgeUrl,
        ...result,
      };

      const response = success
        ? this.createSuccessResult(payload, this.successMessage(action, payload))
        : this.createErrorResult(payload.error || `iPhone ${action} failed`, { result: payload });
      const framePath =
        typeof result.sessionAssetUri === 'string' ? result.sessionAssetUri : undefined;
      const stream = target ? await registerIphoneToolStream(target, context, framePath) : null;
      if (stream) {
        response._meta = {
          ...response._meta,
          appId: stream.appId,
          windowId: stream.windowId,
          streamId: stream.streamId,
          streamSessionId: stream.sessionId,
          registeredDeviceId: stream.registeredDeviceId,
        };
      }
      return response;
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error : String(error));
    }
  }

  private async executeAction(
    action: string,
    args: Record<string, any>,
    bridgeUrl: string,
    context?: ToolExecutionContext,
    resolvedUdid?: string
  ): Promise<BridgePayload> {
    if (action === 'status') {
      return await this.withConfiguredDevices(
        bridgeUrl,
        await this.request(bridgeUrl, 'GET', '/status', undefined, {
          timeoutMs: STATUS_REQUEST_TIMEOUT_MS,
        })
      );
    }

    if (action === 'list') {
      return await this.withConfiguredDevices(
        bridgeUrl,
        await this.request(bridgeUrl, 'GET', '/devices', undefined, {
          timeoutMs: STATUS_REQUEST_TIMEOUT_MS,
        })
      );
    }

    if (action === 'diagnose') {
      const status = await this.request(bridgeUrl, 'GET', '/status', undefined, {
        timeoutMs: STATUS_REQUEST_TIMEOUT_MS,
      });
      const devices = await this.request(bridgeUrl, 'GET', '/devices', undefined, {
        timeoutMs: STATUS_REQUEST_TIMEOUT_MS,
      });
      const interactiveControlReady =
        (status.capabilities as { interactiveControlReady?: unknown } | undefined)
          ?.interactiveControlReady !== false;
      return await this.withConfiguredDevices(bridgeUrl, {
        ok: status.ok !== false && interactiveControlReady,
        ...(!interactiveControlReady
          ? {
              error:
                (status.capabilities as { developerTunnelReady?: unknown } | undefined)
                  ?.developerTunnelReady === false
                  ? 'The iPhone bridge can enumerate the device, but its developer tunnel is unavailable. Inspect ai.aglit.ios-tunneld before interactive validation.'
                  : 'The developer tunnel is available, but phone control is not ready. Inspect capabilities.controlReadiness and appium.lastRecoveries for the failing session or transport; no device input was sent.',
            }
          : {}),
        status,
        devices: devices.devices ?? [],
        deviceDiagnostics: status.deviceDiagnostics,
        bridgeDeviceList: devices,
      });
    }

    if (action === 'stream') {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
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
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      return await this.captureScreenshot(bridgeUrl, udid, args.outputPath, context);
    }

    if (action === 'screenshot_series') {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      const outputPrefix = this.requiredString(args.outputPrefix, 'outputPrefix');
      const count = this.watchCount(args.count);
      const intervalMs = this.watchIntervalMs(args.intervalMs);
      const captures = [];
      for (let index = 0; index < count; index += 1) {
        const outputPath = `${outputPrefix}-${String(index + 1).padStart(2, '0')}.png`;
        const startedAt = new Date().toISOString();
        try {
          const payload = await this.captureScreenshot(bridgeUrl, udid, outputPath, context);
          captures.push({
            ok: payload.ok === true,
            outputPath,
            startedAt,
            backend: payload.backend,
            sessionAssetUri: payload.sessionAssetUri,
            error: payload.error,
          });
        } catch (error) {
          captures.push({
            ok: false,
            outputPath,
            startedAt,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        if (index < count - 1) {
          await sleep(intervalMs);
        }
      }
      return {
        ok: captures.some(capture => capture.ok),
        captures,
        sessionAssetUri: captures.filter(capture => capture.ok && capture.sessionAssetUri).at(-1)
          ?.sessionAssetUri,
      };
    }

    if (action === 'install') {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      const appPath = this.requiredString(args.appPath, 'appPath');
      if (args.local === true) {
        return await this.uploadLocalApp(bridgeUrl, udid, appPath);
      }
      return await this.request(bridgeUrl, 'POST', '/install', { udid, appPath });
    }

    if (action === 'launch') {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      return await this.request(bridgeUrl, 'POST', '/launch', {
        udid,
        bundleId: this.requiredString(args.bundleId, 'bundleId'),
      });
    }

    if (action === 'launch_dev_client') {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      const initialUrl = prepareDevClientUrl(this.requiredString(args.initialUrl, 'initialUrl'));
      const bundleId = this.requiredString(args.bundleId, 'bundleId');
      const launch = await this.request(bridgeUrl, 'POST', '/launch', {
        udid,
        bundleId,
        env: { AGLIT_EXPO_INITIAL_URL: initialUrl },
        payloadUrl: `aglit-ai://expo-development-client/?url=${encodeURIComponent(initialUrl)}`,
        arguments: ['--', '--initialUrl', initialUrl, 'initialUrl', initialUrl],
      });
      if (launch.ok === false || launch.success === false || launch.error) {
        return launch;
      }
      return await this.verifyDevClientLaunch(bridgeUrl, udid, bundleId, initialUrl, launch);
    }

    if (action === 'start_metro_proxy') {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      const payload: Record<string, unknown> = {
        udid,
        targetHost: this.requiredString(args.targetHost, 'targetHost'),
        targetPort: args.targetPort ?? 8081,
      };
      for (const key of ['listenHost', 'listenPort', 'advertisedHost']) {
        if (args[key] !== undefined && args[key] !== null && String(args[key]).trim()) {
          payload[key] = args[key];
        }
      }
      return await this.request(bridgeUrl, 'POST', '/metro-proxy/start', payload);
    }

    if (action === 'tap_and_watch') {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      const bundleId = this.interactiveBundleId(args.bundleId);
      const outputPrefix = this.requiredString(args.outputPrefix, 'outputPrefix');
      const count = this.watchCount(args.count);
      const intervalMs = this.watchIntervalMs(args.intervalMs);
      const requireVisualChange = args.requireVisualChange !== false;
      const preflight = await this.request(
        bridgeUrl,
        'POST',
        '/mobile-action',
        { action: 'source', udid, bundleId },
        { timeoutMs: INTERACTIVE_REQUEST_TIMEOUT_MS }
      );
      const baselinePath = `${outputPrefix}-baseline.png`;
      const baseline = await this.captureScreenshot(bridgeUrl, udid, baselinePath, context);
      const baselineHash = baseline.ok === true ? fileSha256(baselinePath) : null;
      const tap = await this.request(bridgeUrl, 'POST', '/mobile-action', {
        ...args,
        action: 'tap',
        udid,
        bundleId,
      });
      const captures = [];
      let visualChangeDetected = false;
      for (let index = 0; index < count; index += 1) {
        const outputPath = `${outputPrefix}-${String(index + 1).padStart(2, '0')}.png`;
        const startedAt = new Date().toISOString();
        try {
          const payload = await this.captureScreenshot(bridgeUrl, udid, outputPath, context);
          const captureHash = payload.ok === true ? fileSha256(outputPath) : null;
          const changedFromBaseline = Boolean(
            baselineHash && captureHash && baselineHash !== captureHash
          );
          visualChangeDetected ||= changedFromBaseline;
          captures.push({
            ok: payload.ok === true,
            outputPath,
            startedAt,
            backend: payload.backend,
            error: payload.error,
            changedFromBaseline,
            sessionAssetUri: payload.sessionAssetUri,
          });
        } catch (error) {
          captures.push({
            ok: false,
            outputPath,
            startedAt,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        if (index < count - 1) {
          await sleep(intervalMs);
        }
      }
      const verified =
        tap.ok === true &&
        captures.some(capture => capture.ok) &&
        (!requireVisualChange || visualChangeDetected);
      return {
        ok: verified,
        verified,
        visualChangeDetected,
        requireVisualChange,
        preflight: {
          ok: preflight.ok === true,
          sessionId: preflight.sessionId,
        },
        baseline: {
          ok: baseline.ok === true,
          outputPath: baselinePath,
          backend: baseline.backend,
          error: baseline.error,
        },
        tap,
        captures,
        sessionAssetUri: captures.filter(capture => capture.ok && capture.sessionAssetUri).at(-1)
          ?.sessionAssetUri,
        ...(!verified && requireVisualChange
          ? { error: 'Tap completed but no visual change was detected in follow-up captures.' }
          : {}),
      };
    }

    if (action === 'set_value') {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      return await this.request(bridgeUrl, 'POST', '/mobile-action', {
        ...args,
        action: 'set-value',
        udid,
        ...this.optionalInteractiveBundle(args.bundleId),
        text: this.requiredString(args.text, 'text'),
        clearBeforeSet: true,
        verifyExact: true,
      });
    }

    if (action === 'set_orientation') {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      const orientation = this.requiredString(args.orientation, 'orientation').toUpperCase();
      if (!['PORTRAIT', 'LANDSCAPE', 'LANDSCAPE_RIGHT'].includes(orientation)) {
        throw new Error('orientation must be PORTRAIT, LANDSCAPE, or LANDSCAPE_RIGHT');
      }
      return await this.request(
        bridgeUrl,
        'POST',
        '/mobile-action',
        {
          action: 'set-orientation',
          udid,
          orientation,
          ...this.optionalInteractiveBundle(args.bundle_id),
        },
        { timeoutMs: INTERACTIVE_REQUEST_TIMEOUT_MS }
      );
    }

    if (
      action === 'lock' ||
      action === 'wake' ||
      action === 'unlock' ||
      action === 'tap' ||
      action === 'type' ||
      action === 'swipe' ||
      action === 'press' ||
      action === 'source'
    ) {
      const udid = resolvedUdid ?? (await this.resolveUdid(bridgeUrl, args.udid));
      return await this.request(
        bridgeUrl,
        'POST',
        '/mobile-action',
        {
          ...args,
          action,
          udid,
          // Omitting bundleId means attach to the already-active application.
          // Never silently launch the Aglit app during a coordinate action: that
          // mutates the route under test and can make a destructive relaunch look
          // like successful input validation.
          ...this.optionalInteractiveBundle(args.bundleId),
        },
        { timeoutMs: INTERACTIVE_REQUEST_TIMEOUT_MS }
      );
    }

    throw new Error(`Unsupported iPhone action: ${action}`);
  }

  private async verifyDevClientLaunch(
    bridgeUrl: string,
    udid: string,
    bundleId: string,
    initialUrl: string,
    launch: BridgePayload
  ): Promise<BridgePayload> {
    const expectedHost = (() => {
      try {
        return new URL(initialUrl).host.toLowerCase();
      } catch {
        return '';
      }
    })();
    let lastSource = '';
    let launcherVisible = false;

    for (let attempt = 1; attempt <= DEV_CLIENT_VERIFY_ATTEMPTS; attempt += 1) {
      const sourceResult = await this.request(
        bridgeUrl,
        'POST',
        '/mobile-action',
        {
          action: 'source',
          udid,
          bundleId,
          keepSession: true,
          ...(typeof launch.sessionId === 'string' && launch.sessionId
            ? { sessionId: launch.sessionId }
            : {}),
        },
        { timeoutMs: INTERACTIVE_REQUEST_TIMEOUT_MS }
      );
      lastSource = typeof sourceResult.source === 'string' ? sourceResult.source : '';
      const normalizedSource = lastSource.toLowerCase();
      const noServersFound = normalizedSource.includes('no development servers found');
      launcherVisible =
        noServersFound ||
        normalizedSource.includes('enter url manually') ||
        normalizedSource.includes('recently opened') ||
        normalizedSource.includes('scan qr code');
      const requestedUrlObserved =
        normalizedSource.includes(initialUrl.toLowerCase()) ||
        (expectedHost.length > 0 && normalizedSource.includes(expectedHost));
      const visibleElementCount = (lastSource.match(/XCUIElementType/g) ?? []).length;
      const appContentVisible = visibleElementCount > 1 && !launcherVisible;

      if (noServersFound && attempt === DEV_CLIENT_VERIFY_ATTEMPTS) {
        return {
          ...launch,
          ok: false,
          success: false,
          launchVerified: false,
          requestedUrl: initialUrl,
          verificationAttempts: DEV_CLIENT_VERIFY_ATTEMPTS,
          error:
            'iPhone dev client did not open the requested Metro URL; the launcher remained on "No development servers found".',
        };
      }

      if ((requestedUrlObserved && !launcherVisible) || appContentVisible) {
        return {
          ...launch,
          ok: true,
          success: true,
          launchVerified: true,
          requestedUrl: initialUrl,
          requestedUrlObserved,
          appContentVisible,
          verificationAttempts: attempt,
        };
      }

      if (attempt < DEV_CLIENT_VERIFY_ATTEMPTS) {
        await sleep(DEV_CLIENT_VERIFY_INTERVAL_MS);
      }
    }

    return {
      ...launch,
      ok: false,
      success: false,
      launchVerified: false,
      requestedUrl: initialUrl,
      verificationAttempts: DEV_CLIENT_VERIFY_ATTEMPTS,
      launcherVisible,
      sourceAvailable: lastSource.length > 0,
      error:
        'iPhone dev client launch could not verify that the requested Metro URL opened on the physical device.',
    };
  }

  private async resolveUdid(bridgeUrl: string, requestedUdid: unknown): Promise<string> {
    const devices = await this.listDevices(bridgeUrl);
    const configuredDevices = this.getConfiguredIosDevices(bridgeUrl);

    if (typeof requestedUdid === 'string' && requestedUdid.trim().length > 0) {
      const udid = requestedUdid.trim();
      const matchedDevice = devices.find(device => device.udid === udid);
      const configuredDevice = configuredDevices.find(device => device.udid === udid);
      if (!matchedDevice && !configuredDevice) {
        throw new Error(
          `Requested iPhone ${udid} is not connected or available from the host bridge.`
        );
      }
      return udid;
    }

    const udid = devices.find(device => typeof device.udid === 'string')?.udid;
    if (udid) {
      return udid;
    }

    const configuredUdid = configuredDevices.find(device => typeof device.udid === 'string')?.udid;
    if (configuredUdid) {
      return configuredUdid;
    }

    throw new Error('No connected iPhone was returned by the host bridge.');
  }

  private async listDevices(bridgeUrl: string): Promise<BridgeDevice[]> {
    const status = await this.request(bridgeUrl, 'GET', '/devices');
    return Array.isArray(status.devices) ? status.devices : [];
  }

  private async findDevice(bridgeUrl: string, udid: string): Promise<BridgeDevice | undefined> {
    const status = await this.request(bridgeUrl, 'GET', '/devices');
    return (
      status.devices?.find(device => device.udid === udid) ??
      this.getConfiguredIosDevices(bridgeUrl).find(device => device.udid === udid)
    );
  }

  private async withConfiguredDevices(
    bridgeUrl: string,
    payload: BridgePayload
  ): Promise<BridgePayload> {
    const configuredDevices = this.getConfiguredIosDevices(bridgeUrl);
    if (configuredDevices.length === 0) {
      return payload;
    }
    return {
      ...payload,
      configuredDevices,
      note:
        Array.isArray(payload.devices) && payload.devices.length === 0
          ? 'No connected iPhone was listed by the host bridge. Configured managed-device iPhones are included for direct retry diagnostics only.'
          : payload.note,
    };
  }

  private getConfiguredIosDevices(bridgeUrl: string): BridgeDevice[] {
    const iosDevices = this.getRegisteredIosDevices();
    const normalizedBridgeUrl = normalizeBridgeUrl(bridgeUrl);
    const configuredIosDevices =
      iosDevices.length > 0
        ? iosDevices
        : this.getEnvironmentConfiguredIosDevices(normalizedBridgeUrl);
    return configuredIosDevices
      .filter(device => device && typeof device === 'object')
      .filter(device => {
        const configuredBridgeUrl =
          typeof device.bridgeUrl === 'string' && device.bridgeUrl.trim()
            ? normalizeBridgeUrl(device.bridgeUrl)
            : normalizedBridgeUrl;
        return configuredBridgeUrl === normalizedBridgeUrl;
      })
      .map(device => ({
        udid: typeof device.udid === 'string' ? device.udid : undefined,
        name: typeof device.name === 'string' ? device.name : null,
        bundleId: typeof device.bundleId === 'string' ? device.bundleId : undefined,
        bridgeUrl:
          typeof device.bridgeUrl === 'string' && device.bridgeUrl.trim()
            ? normalizeBridgeUrl(device.bridgeUrl)
            : normalizedBridgeUrl,
        configured: true,
      }))
      .filter(device => typeof device.udid === 'string' && device.udid.length > 0);
  }

  private resolveBridgeUrl(requestedBridgeUrl: unknown): string {
    if (typeof requestedBridgeUrl === 'string' && requestedBridgeUrl.trim().length > 0) {
      return rewriteTartGuestBridgeUrl(normalizeBridgeUrl(requestedBridgeUrl));
    }
    if (process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL?.trim()) {
      return rewriteTartGuestBridgeUrl(
        normalizeBridgeUrl(process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL)
      );
    }
    const bridgeUrls = [...new Set(this.getRegisteredIosDevices().map(device => device.bridgeUrl))];
    if (bridgeUrls.length > 1) {
      throw new Error(
        'Multiple registered iOS bridges are available; select an explicit bridge URL.'
      );
    }
    return rewriteTartGuestBridgeUrl(normalizeBridgeUrl(bridgeUrls[0]));
  }

  private getManagedDeviceId(): string {
    return (process.env.AGLIT_MANAGED_DEVICE_ID || process.env.AGLIT_DEVICE_ID || '').trim();
  }

  private getRegisteredIosDevices(): Array<{
    udid: string;
    name: string;
    bridgeUrl: string;
    bundleId: string;
  }> {
    const hostDeviceId = this.getManagedDeviceId();
    if (!hostDeviceId) return [];
    const registry = normalizeRegisteredDeviceCatalog(registeredDeviceCatalog);
    return registry.runtimeRegistrations.flatMap(runtime => {
      const connection = runtime.connection;
      if (connection.transport !== 'ios_bridge' || connection.hostDeviceId !== hostDeviceId)
        return [];
      const device = registry.devices.find(
        entry => entry.descriptor.deviceId === runtime.deviceId
      )!;
      return [
        {
          udid: connection.udid,
          name: device.descriptor.displayName,
          bridgeUrl: connection.bridgeUrl,
          bundleId: DEFAULT_IOS_BUNDLE_ID,
        },
      ];
    });
  }

  private getEnvironmentConfiguredIosDevices(bridgeUrl: string): Array<Record<string, unknown>> {
    const udid = process.env.AGLIT_IOS_DEVICE_UDID?.trim();
    if (udid) {
      return [
        {
          name: process.env.AGLIT_IOS_DEVICE_NAME?.trim() || 'iPhone',
          udid,
          bridgeUrl: process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL?.trim() || bridgeUrl,
          bundleId: process.env.AGLIT_IOS_BUNDLE_ID?.trim() || DEFAULT_IOS_BUNDLE_ID,
        },
      ];
    }
    return [];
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
    const ambiguousInput = pathname === '/mobile-action' && body?.action !== 'source';
    const timeoutMessage =
      `Host iOS bridge ${method} ${pathname} timed out after ${timeoutMs}ms` +
      (ambiguousInput
        ? '. Input outcome is unknown and was not replayed. Inspect the physical device before issuing more input.'
        : '');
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
      clearTimeout(timeout);
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(timeoutMessage);
      }
      throw error;
    }
    try {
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
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(timeoutMessage);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async captureScreenshot(
    bridgeUrl: string,
    udid: string,
    outputPath?: unknown,
    context?: ToolExecutionContext,
    timeoutMs = WATCH_REQUEST_TIMEOUT_MS
  ): Promise<BridgePayload> {
    const payload = await this.request(
      bridgeUrl,
      'POST',
      '/screenshot',
      // Proof capture must be passive. A SpringBoard-bound WDA fallback can
      // background the application being validated when native capture is
      // merely slow, invalidating every subsequent interaction check.
      { udid, allowWda: false, systemUi: false },
      { timeoutMs }
    );
    const explicitOutputPath =
      typeof outputPath === 'string' && outputPath.trim() ? outputPath.trim() : null;
    const defaultTarget = explicitOutputPath ? null : this.defaultScreenshotTarget(context);
    const resolvedOutputPath = explicitOutputPath ?? defaultTarget?.outputPath ?? null;
    if (payload.ok && resolvedOutputPath) {
      fs.mkdirSync(path.dirname(resolvedOutputPath), { recursive: true });
      let persisted = false;
      if (payload.pngBase64) {
        fs.writeFileSync(resolvedOutputPath, Buffer.from(payload.pngBase64, 'base64'));
        persisted = true;
      } else {
        const bridgeOutputPath =
          typeof payload.outputPath === 'string' ? payload.outputPath.trim() : '';
        if (bridgeOutputPath && fs.existsSync(bridgeOutputPath)) {
          const sourcePath = path.resolve(bridgeOutputPath);
          const targetPath = path.resolve(resolvedOutputPath);
          if (sourcePath !== targetPath) {
            try {
              fs.renameSync(sourcePath, targetPath);
            } catch {
              fs.copyFileSync(sourcePath, targetPath);
              fs.unlinkSync(sourcePath);
            }
          }
          persisted = true;
        }
      }
      delete payload.pngBase64;
      if (persisted) {
        payload.outputPath = resolvedOutputPath;
        if (defaultTarget) {
          payload.sessionAssetUri = defaultTarget.sessionAssetUri;
        } else {
          const proofTarget = this.defaultScreenshotTarget(context);
          if (proofTarget) {
            try {
              fs.mkdirSync(path.dirname(proofTarget.outputPath), { recursive: true });
              fs.copyFileSync(resolvedOutputPath, proofTarget.outputPath);
              payload.sessionAssetUri = proofTarget.sessionAssetUri;
            } catch {
              console.warn('[IphoneTool] Scoped screenshot proof unavailable');
            }
          }
        }
      } else if (defaultTarget) {
        throw new Error('iPhone bridge did not return accessible screenshot data');
      }
    }
    return payload;
  }

  private defaultScreenshotTarget(
    context?: ToolExecutionContext
  ): { outputPath: string; sessionAssetUri: string } | null {
    const sessionId = typeof context?.sessionId === 'string' ? context.sessionId.trim() : '';
    const agentId = typeof context?.agentId === 'string' ? context.agentId.trim() : '';
    if (
      !agentId ||
      !sessionId ||
      sessionId === 'hidden' ||
      context?.persistExecution === false ||
      context?.abortSignal?.aborted
    ) {
      return null;
    }
    const safeAgentId = sanitizePathPart(agentId);
    const safeSessionId = sanitizePathPart(sessionId);
    const sessionDir = path.join(
      defaultUserDataPath(),
      'agents',
      safeAgentId,
      'sessions',
      safeSessionId
    );
    const fileName = `iphone-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
    return {
      outputPath: path.join(sessionDir, 'iphone', fileName),
      sessionAssetUri:
        `/session-assets/${encodeURIComponent(safeAgentId)}/${encodeURIComponent(safeSessionId)}` +
        `/iphone/${encodeURIComponent(fileName)}`,
    };
  }

  private watchCount(value: unknown): number {
    return Math.max(1, Math.min(typeof value === 'number' ? Math.floor(value) : 6, 60));
  }

  private watchIntervalMs(value: unknown): number {
    return Math.max(1000, typeof value === 'number' ? Math.floor(value) : 10000);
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

  private interactiveBundleId(value: unknown): string {
    return typeof value === 'string' && value.trim().length > 0
      ? value.trim()
      : DEFAULT_IOS_BUNDLE_ID;
  }

  private optionalInteractiveBundle(value: unknown): { bundleId?: string } {
    return typeof value === 'string' && value.trim().length > 0 ? { bundleId: value.trim() } : {};
  }

  private successMessage(action: string, payload: Record<string, unknown>): string {
    if (action === 'stream') {
      return `iPhone stream ready: ${payload.streamUrl}`;
    }
    if (action === 'screenshot') {
      return `iPhone screenshot captured${payload.outputPath ? ` at ${payload.outputPath}` : ''}.`;
    }
    if (action === 'screenshot_series' || action === 'tap_and_watch') {
      const captures = Array.isArray(payload.captures) ? payload.captures.length : 0;
      return `iPhone ${action} completed with ${captures} capture${captures === 1 ? '' : 's'}.`;
    }
    if (action === 'list') {
      const count = Array.isArray(payload.devices) ? payload.devices.length : 0;
      return `iPhone list completed. ${count} device${count === 1 ? '' : 's'} available.`;
    }
    return `iPhone ${action} completed.`;
  }
}
