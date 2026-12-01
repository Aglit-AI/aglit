import { localSimulatorAdapter } from '../../../../devices/local-ios-simulators';
import { dispatchNativeDeviceAction } from '../../../../devices/device-control-events';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { rewriteTartGuestBridgeUrl } from '../../common/tart-guest-gateway';
import { buildHostIphoneVideoUrl, hostIphoneVideoOperation } from '@aglit-ai/types/generated/host-ios-bridge-client';
import { type BridgePayload, getBridgeToken, normalizeBridgeUrl, requestIphoneBridge } from './iphone-bridge-request';

const STATUS_REQUEST_TIMEOUT_MS = 30000;
const WATCH_REQUEST_TIMEOUT_MS = 120000;

/** Internal transport for an exact registration admitted by the shared browser viewer.
 * Assignment, session custody and capabilities remain enforced by the caller.
 * No agent tool, implicit USB discovery, app relaunch or desktop target switching.
 */
export class RegisteredIphoneAdapter {
  async executeRegisteredAction(
    action: string,
    args: Record<string, unknown>,
    connection: { hostDeviceId?: string; bridgeUrl: string; udid: string; simulatorRuntimeId?: string },
    context?: ToolExecutionContext
  ): Promise<void> {
    if (connection.simulatorRuntimeId) {
      // Three bounded host/identity checks plus cold HID initialization.
      const local = localSimulatorAdapter(connection);
      const result = local ? await local.action(action, args) : await this.request(rewriteTartGuestBridgeUrl(normalizeBridgeUrl(connection.bridgeUrl)),
        'POST', '/simulator/action', { ...args, action, udid: connection.udid,
          runtimeId: connection.simulatorRuntimeId }, { timeoutMs: 80000 });
      if (result.ok !== true) throw Error('Registered simulator input was rejected');
      return;
    }
    const result = await this.executeControlAction(
      action,
      { ...args, udid: connection.udid },
      rewriteTartGuestBridgeUrl(normalizeBridgeUrl(connection.bridgeUrl)),
      context
    );
    if (result.ok === false || result.success === false || result.error) {
      const reason = typeof result.error === 'string' && result.error.trim() ? `: ${result.error.trim()}` : '';
      throw new Error(`Registered iPhone input was rejected${reason}`);
    }
  }

  /** Continuous native video for an already authorized registration. */
  async openRegisteredVideo(
    connection: { udid: string; bridgeUrl: string; simulatorRuntimeId?: string },
    signal: AbortSignal
  ): Promise<ReadableStream<Uint8Array>> {
    if (connection.simulatorRuntimeId) throw Error('Simulator viewing uses registered screen capture');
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
  async captureRegisteredScreen(connection: { hostDeviceId?: string; bridgeUrl: string; udid: string; simulatorRuntimeId?: string }): Promise<Buffer> {
    const local = connection.simulatorRuntimeId ? localSimulatorAdapter(connection) : null;
    const payload = local ? await local.screenshot() : await this.request(
      rewriteTartGuestBridgeUrl(normalizeBridgeUrl(connection.bridgeUrl)),
      'POST',
      connection.simulatorRuntimeId ? '/simulator/screenshot' : '/screenshot',
      connection.simulatorRuntimeId ? { udid: connection.udid, runtimeId: connection.simulatorRuntimeId }
        : { udid: connection.udid, allowWda: false, systemUi: false },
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


  private executeControlAction(
    action: string, args: Record<string, unknown>, bridgeUrl: string,
    _context?: ToolExecutionContext
  ): Promise<BridgePayload> {
    return dispatchNativeDeviceAction('ios', action, args, (nativeAction, nativeArgs) =>
      this.request(bridgeUrl, 'POST', '/mobile-action', {
        ...args, ...nativeArgs, action: nativeAction, udid: args.udid,
      }, { timeoutMs: STATUS_REQUEST_TIMEOUT_MS }));
  }

  private request(
    bridgeUrl: string, method: 'GET' | 'POST', pathname: string,
    body?: Record<string, unknown>, options: { timeoutMs?: number } = {}
  ): Promise<BridgePayload> {
    return requestIphoneBridge(bridgeUrl, method, pathname, body, options);
  }
}
