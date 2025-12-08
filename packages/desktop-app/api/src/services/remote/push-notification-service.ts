import * as crypto from 'crypto';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';
import type {
  DeviceRegistrationRequest,
  PushNotificationDeliveryResult,
  PushNotificationPayload,
  PushNotificationService as PushService,
  RegisteredPushDevice,
} from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import { getRemoteInfraConfig } from '../../config/remote-config';

const STORAGE_NAMESPACE = 'push-devices';

// Bundle ID for the mobile app (must match app.json)
// Loaded from env (set in root .env.shared), falls back to production value
const MOBILE_BUNDLE_ID = process.env.APPLE_BUNDLE_ID || 'ai.aglit.mobile';

/**
 * Check if we're running in development mode
 */
function isDevMode(): boolean {
  return (
    process.env.NODE_ENV === 'development' ||
    process.env.AGLIT_DEV_MODE === '1' ||
    process.env.AGLIT_USE_SIMCTL_PUSH === '1'
  );
}

/**
 * Check if a push token looks like a valid APNs device token.
 * Real APNs tokens are 64-character hex strings.
 * Simulator tokens typically start with "simulator-" or "test-".
 */
function isValidApnsToken(token: string): boolean {
  // Simulator/test tokens - never valid for APNs
  if (token.startsWith('simulator-') || token.startsWith('test-')) {
    return false;
  }
  // Real APNs tokens are 64 hex characters (sometimes with spaces/brackets that get cleaned)
  const cleanToken = token.replace(/[<>\s]/g, '');
  // Must be 64 hex characters
  return /^[a-fA-F0-9]{64}$/.test(cleanToken);
}

/**
 * Get all booted iOS simulator UDIDs
 */
function getBootedSimulatorUdids(): string[] {
  if (os.platform() !== 'darwin') {
    return [];
  }

  try {
    const output = execSync('xcrun simctl list devices booted -j', {
      encoding: 'utf8',
      timeout: 5000,
    });
    const data = JSON.parse(output) as {
      devices: Record<string, Array<{ udid: string; state: string }>>;
    };
    const udids: string[] = [];

    for (const devices of Object.values(data.devices)) {
      for (const device of devices) {
        if (device.state === 'Booted') {
          udids.push(device.udid);
        }
      }
    }

    return udids;
  } catch (error) {
    console.warn('🔔 [PushNotificationService] Failed to get booted simulators:', error);
    return [];
  }
}

/**
 * Send a push notification to a simulator using xcrun simctl push
 */
function sendSimulatorPush(
  simulatorUdid: string,
  payload: PushNotificationPayload
): { success: boolean; error?: string } {
  try {
    // Create APNs-style payload for simctl
    const apnsPayload = {
      aps: {
        alert: {
          title: payload.title,
          body: payload.body,
        },
        sound: 'default',
        'mutable-content': 1,
      },
      // Custom data
      ...payload.data,
      type: payload.type,
    };

    // Write payload to temp file (simctl push requires a file)
    const tempFile = path.join(os.tmpdir(), `aglit-push-${Date.now()}.json`);
    fs.writeFileSync(tempFile, JSON.stringify(apnsPayload, null, 2));

    try {
      // Send push notification via simctl
      execSync(`xcrun simctl push "${simulatorUdid}" "${MOBILE_BUNDLE_ID}" "${tempFile}"`, {
        encoding: 'utf8',
        timeout: 10000,
      });

      console.log(
        `✅ [PushNotificationService] Sent simulator push to ${simulatorUdid.slice(0, 8)}...`
      );
      return { success: true };
    } finally {
      // Clean up temp file
      try {
        fs.unlinkSync(tempFile);
      } catch {
        // Ignore cleanup errors
      }
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`❌ [PushNotificationService] Simulator push failed:`, errorMessage);
    return { success: false, error: errorMessage };
  }
}

/**
 * Push Notification Service
 *
 * Manages device registration and push notification delivery for mobile clients.
 * Sends notifications via the cloud relay at app.aglit.ai which handles APNs communication.
 *
 * Storage: ~/.aglit-ai/push-devices/{deviceId}.json
 */
@singleton()
export class PushNotificationService {
  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    console.log('🔔 [PushNotificationService] Initialized');
  }

  /**
   * Generate a unique device ID
   */
  private generateDeviceId(): string {
    return `device_${crypto.randomBytes(16).toString('hex')}`;
  }

  /**
   * Register a device for push notifications
   */
  async registerDevice(
    userEmail: string,
    request: DeviceRegistrationRequest
  ): Promise<{ success: boolean; deviceId?: string; error?: string }> {
    try {
      console.log(`🔔 [PushNotificationService] Registering device for user: ${userEmail}`);

      // Check if device with same push token already exists
      const existingDevice = await this.findDeviceByPushToken(request.pushToken);
      if (existingDevice) {
        // Update existing device
        const updatedDevice: RegisteredPushDevice = {
          ...existingDevice,
          userEmail,
          deviceLabel: request.deviceLabel,
          deviceFingerprint: request.deviceFingerprint ?? existingDevice.deviceFingerprint,
          appVersion: request.appVersion ?? existingDevice.appVersion,
          osVersion: request.osVersion ?? existingDevice.osVersion,
          updatedAt: new Date().toISOString(),
          status: 'active',
        };

        await this.storageManager.put(STORAGE_NAMESPACE, existingDevice.deviceId, updatedDevice);
        console.log(
          `🔔 [PushNotificationService] Updated existing device: ${existingDevice.deviceId}`
        );

        return { success: true, deviceId: existingDevice.deviceId };
      }

      // Create new device registration
      const deviceId = this.generateDeviceId();
      const now = new Date().toISOString();

      // Infer service from platform if not provided
      const service: PushService = request.service ?? (request.platform === 'ios' ? 'apns' : 'fcm');

      const device: RegisteredPushDevice = {
        deviceId,
        userEmail,
        pushToken: request.pushToken,
        platform: request.platform,
        service,
        deviceLabel: request.deviceLabel,
        deviceFingerprint: request.deviceFingerprint ?? null,
        appVersion: request.appVersion ?? null,
        osVersion: request.osVersion ?? null,
        createdAt: now,
        updatedAt: now,
        lastNotificationAt: null,
        status: 'active',
      };

      await this.storageManager.put(STORAGE_NAMESPACE, deviceId, device);
      console.log(`🔔 [PushNotificationService] Registered new device: ${deviceId}`);

      return { success: true, deviceId };
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to register device:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to register device',
      };
    }
  }

  /**
   * Unregister a device
   */
  async unregisterDevice(
    userEmail: string,
    deviceId: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      console.log(
        `🔔 [PushNotificationService] Unregistering device ${deviceId} for user: ${userEmail}`
      );

      const device = await this.storageManager.get<RegisteredPushDevice>(
        STORAGE_NAMESPACE,
        deviceId
      );

      if (!device) {
        return { success: false, error: 'Device not found' };
      }

      // Verify ownership
      if (device.userEmail !== userEmail) {
        console.warn(
          `🚫 [PushNotificationService] User ${userEmail} attempted to unregister device owned by ${device.userEmail}`
        );
        return { success: false, error: 'Unauthorized' };
      }

      await this.storageManager.delete(STORAGE_NAMESPACE, deviceId);
      console.log(`🔔 [PushNotificationService] Unregistered device: ${deviceId}`);

      return { success: true };
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to unregister device:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to unregister device',
      };
    }
  }

  /**
   * Get all devices for a user
   */
  async getUserDevices(userEmail: string): Promise<RegisteredPushDevice[]> {
    try {
      const allDeviceIds = await this.storageManager.list(STORAGE_NAMESPACE);
      const devices: RegisteredPushDevice[] = [];

      for (const deviceId of allDeviceIds) {
        const device = await this.storageManager.get<RegisteredPushDevice>(
          STORAGE_NAMESPACE,
          deviceId
        );
        if (device && device.userEmail === userEmail && device.status === 'active') {
          devices.push(device);
        }
      }

      return devices;
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to get user devices:', error);
      return [];
    }
  }

  /**
   * Find a device by push token
   */
  private async findDeviceByPushToken(pushToken: string): Promise<RegisteredPushDevice | null> {
    try {
      const allDeviceIds = await this.storageManager.list(STORAGE_NAMESPACE);

      for (const deviceId of allDeviceIds) {
        const device = await this.storageManager.get<RegisteredPushDevice>(
          STORAGE_NAMESPACE,
          deviceId
        );
        if (device && device.pushToken === pushToken) {
          return device;
        }
      }

      return null;
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to find device by push token:', error);
      return null;
    }
  }

  /**
   * Send a push notification to all of a user's devices
   *
   * In dev mode on macOS, uses xcrun simctl push to send to booted simulators
   * instead of the APNs relay (which requires real device tokens).
   */
  async sendToUser(
    userEmail: string,
    payload: PushNotificationPayload
  ): Promise<PushNotificationDeliveryResult[]> {
    const results: PushNotificationDeliveryResult[] = [];

    // In dev mode, send to all booted simulators via simctl instead of APNs
    if (isDevMode() && os.platform() === 'darwin') {
      const simulatorUdids = getBootedSimulatorUdids();

      if (simulatorUdids.length === 0) {
        console.log(
          `🔔 [PushNotificationService] Dev mode: No booted simulators found for push notifications`
        );
        return results;
      }

      console.log(
        `🔔 [PushNotificationService] Dev mode: Sending notification to ${simulatorUdids.length} booted simulator(s)`
      );

      for (const udid of simulatorUdids) {
        const result = sendSimulatorPush(udid, payload);
        results.push({
          deviceId: `simulator_${udid.slice(0, 8)}`,
          success: result.success,
          error: result.error,
          timestamp: new Date().toISOString(),
        });
      }

      return results;
    }

    // Production mode: send to registered devices via APNs relay
    const devices = await this.getUserDevices(userEmail);

    if (devices.length === 0) {
      console.log(`🔔 [PushNotificationService] No devices registered for user: ${userEmail}`);
      return results;
    }

    console.log(
      `🔔 [PushNotificationService] Sending notification to ${devices.length} devices for user: ${userEmail}`
    );

    for (const device of devices) {
      const result = await this.sendToDevice(device, payload);
      results.push(result);
    }

    return results;
  }

  /**
   * Send a push notification to a specific device via the APNs relay
   */
  private async sendToDevice(
    device: RegisteredPushDevice,
    payload: PushNotificationPayload
  ): Promise<PushNotificationDeliveryResult> {
    const timestamp = new Date().toISOString();

    // Only iOS devices are supported for native APNs
    if (device.platform !== 'ios') {
      console.log(
        `🔔 [PushNotificationService] Skipping non-iOS device ${device.deviceId} (platform: ${device.platform})`
      );
      return {
        deviceId: device.deviceId,
        success: false,
        error: 'Only iOS devices are supported',
        timestamp,
      };
    }

    // In production, skip simulator/invalid tokens - they will never work with real APNs
    // In dev mode, we use simctl push instead (handled in sendToUser)
    if (!isDevMode() && !isValidApnsToken(device.pushToken)) {
      console.log(
        `🔔 [PushNotificationService] Skipping invalid/simulator token for device ${device.deviceId}: ${device.pushToken.substring(0, 20)}...`
      );
      return {
        deviceId: device.deviceId,
        success: false,
        error: 'Invalid or simulator token - not sending to APNs',
        timestamp,
      };
    }

    try {
      // Use dedicated push relay URL if set, otherwise fall back to production.
      // APNs requires HTTP/2 which wrangler dev doesn't support, so we always
      // use the deployed worker for push notifications.
      const config = getRemoteInfraConfig();
      const pushRelayBaseUrl =
        process.env.AGLIT_PUSH_RELAY_URL ||
        (config.managementApiUrl.includes('localhost')
          ? 'https://app.aglit.ai/api'
          : config.managementApiUrl);
      const relayUrl = `${pushRelayBaseUrl}/push/relay`;

      console.log(
        `🔔 [PushNotificationService] Sending notification to device ${device.deviceId} via ${relayUrl}`
      );

      const response = await fetch(relayUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          // APNs device token
          deviceToken: device.pushToken,
          // Notification content
          title: payload.title,
          body: payload.body,
          // Custom data payload for the app
          data: {
            ...payload.data,
            type: payload.type,
          },
        }),
      });

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        const errorMessage = (errorBody as { error?: string }).error || `HTTP ${response.status}`;

        // Handle specific APNs errors
        if (response.status === 410) {
          // Device token is no longer valid - mark device as expired
          console.log(
            `🔔 [PushNotificationService] Device token expired, marking device as expired: ${device.deviceId}`
          );
          await this.storageManager.put(STORAGE_NAMESPACE, device.deviceId, {
            ...device,
            status: 'expired',
            updatedAt: timestamp,
          });
        }

        throw new Error(errorMessage);
      }

      // Update last notification timestamp
      await this.storageManager.put(STORAGE_NAMESPACE, device.deviceId, {
        ...device,
        lastNotificationAt: timestamp,
        updatedAt: timestamp,
      });

      console.log(`✅ [PushNotificationService] Notification sent to device ${device.deviceId}`);

      return {
        deviceId: device.deviceId,
        success: true,
        timestamp,
      };
    } catch (error) {
      console.error(
        `❌ [PushNotificationService] Failed to send notification to device ${device.deviceId}:`,
        error
      );

      return {
        deviceId: device.deviceId,
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        timestamp,
      };
    }
  }

  /**
   * Send a tool approval notification
   */
  async sendToolApprovalNotification(
    userEmail: string,
    agentId: string,
    agentName: string,
    sessionId: string,
    id: string,
    toolName: string,
    toolReason?: string
  ): Promise<PushNotificationDeliveryResult[]> {
    // Format: "<agent name> wants to use: <tool name>. Reason: <tool reason>"
    const body = toolReason
      ? `${agentName} wants to use: ${toolName}. Reason: ${toolReason}`
      : `${agentName} wants to use: ${toolName}`;

    const payload: PushNotificationPayload = {
      type: 'tool_approval_required',
      title: 'Tool Approval Required',
      body,
      data: {
        agentId,
        agentName,
        sessionId,
        id,
        toolName,
        toolReason,
        deepLink: `aglit-ai://session/${agentId}/${sessionId}`,
      },
    };

    return this.sendToUser(userEmail, payload);
  }

  /**
   * Send a session completed notification
   *
   * Title: "Aglit Assistant responded to "<user message>""
   * Body: The final answer from finalize_task
   */
  async sendSessionCompletedNotification(
    userEmail: string,
    agentId: string,
    agentName: string,
    sessionId: string,
    finalMessage: string,
    initialUserMessage: string
  ): Promise<PushNotificationDeliveryResult[]> {
    // Truncate user message for title (keep it readable)
    const MAX_TITLE_USER_MSG_LENGTH = 50;
    const truncatedUserMsg =
      initialUserMessage.length > MAX_TITLE_USER_MSG_LENGTH
        ? `${initialUserMessage.slice(0, MAX_TITLE_USER_MSG_LENGTH)}…`
        : initialUserMessage;
    const title = `${agentName} responded to "${truncatedUserMsg}"`;

    // Truncate finalMessage for notification body (iOS limits to ~178 chars visible)
    const MAX_BODY_LENGTH = 150;
    const body =
      finalMessage.length > MAX_BODY_LENGTH
        ? `${finalMessage.slice(0, MAX_BODY_LENGTH)}…`
        : finalMessage;

    const payload: PushNotificationPayload = {
      type: 'session_completed',
      title,
      body,
      data: {
        agentId,
        agentName,
        sessionId,
        deepLink: `aglit-ai://session/${agentId}/${sessionId}`,
      },
    };

    return this.sendToUser(userEmail, payload);
  }

  /**
   * Send a session error notification
   */
  async sendSessionErrorNotification(
    userEmail: string,
    agentId: string,
    agentName: string,
    sessionId: string,
    errorMessage?: string
  ): Promise<PushNotificationDeliveryResult[]> {
    const payload: PushNotificationPayload = {
      type: 'session_error',
      title: `${agentName} encountered an error`,
      body: errorMessage ?? 'An error occurred during your conversation.',
      data: {
        agentId,
        agentName,
        sessionId,
        deepLink: `aglit-ai://session/${agentId}/${sessionId}`,
      },
    };

    return this.sendToUser(userEmail, payload);
  }

  /**
   * Revoke a device (mark as revoked without deleting)
   */
  async revokeDevice(
    userEmail: string,
    deviceId: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const device = await this.storageManager.get<RegisteredPushDevice>(
        STORAGE_NAMESPACE,
        deviceId
      );

      if (!device) {
        return { success: false, error: 'Device not found' };
      }

      if (device.userEmail !== userEmail) {
        return { success: false, error: 'Unauthorized' };
      }

      const updatedDevice: RegisteredPushDevice = {
        ...device,
        status: 'revoked',
        updatedAt: new Date().toISOString(),
      };

      await this.storageManager.put(STORAGE_NAMESPACE, deviceId, updatedDevice);
      console.log(`🔔 [PushNotificationService] Revoked device: ${deviceId}`);

      return { success: true };
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to revoke device:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to revoke device',
      };
    }
  }
}
