import type {
  DeviceRegistrationRequest,
  PushNotificationCategory,
  PushNotificationDeliveryResult,
  PushNotificationPayload,
  PushNotificationService as PushService,
  RegisteredPushDevice,
} from '@aglit-ai/types';
import { execSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';
import { APP_SCHEME } from '../../config/app-scheme';
import { getRemoteInfraConfig } from '../../config/remote-config';
import { FileStorageManager } from '../core/file-storage-manager';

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
        // Category for actionable notifications - MUST be set for iOS to show action buttons
        ...(payload.category ? { category: payload.category } : {}),
      },
      // Custom data
      ...payload.data,
      type: payload.type,
      // Include actionable flag
      ...(payload.actionable !== undefined ? { actionable: payload.actionable } : {}),
      // Include image URL for rich notifications (processed by Notification Service Extension)
      ...(payload.imageUrl ? { imageUrl: payload.imageUrl } : {}),
    };

    // Write payload to temp file (simctl push requires a file)
    const tempFile = path.join(os.tmpdir(), `aglit-push-${Date.now()}.json`);
    console.log(
      `🔔 [PushNotificationService] Simulator push payload:`,
      JSON.stringify(apnsPayload, null, 2)
    );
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
   *
   * In production, calls the cloud /me/push/send endpoint which authenticates
   * via access token, reads device tokens from KV storage, and sends via APNs.
   */
  async sendToUser(
    accessToken: string,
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

    // Production mode: call cloud API to send to registered devices
    // Device tokens are now stored in Cloudflare KV, not locally
    // The cloud API authenticates the user via access token
    try {
      const config = getRemoteInfraConfig();
      const pushSendBaseUrl =
        process.env.AGLIT_PUSH_RELAY_URL ||
        (config.managementApiUrl.includes('localhost')
          ? 'https://app.aglit.ai/api'
          : config.managementApiUrl);
      const sendUrl = `${pushSendBaseUrl}/users/me/push/send`;

      console.log(`🔔 [PushNotificationService] Sending notification via ${sendUrl}`);

      const response = await fetch(sendUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ payload }),
      });

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        const errorMessage = (errorBody as { error?: string }).error || `HTTP ${response.status}`;
        throw new Error(errorMessage);
      }

      const responseData = (await response.json()) as {
        success: boolean;
        sent: number;
        results: Array<{ deviceId: string; success: boolean; error?: string }>;
      };

      console.log(`✅ [PushNotificationService] Cloud API sent ${responseData.sent} notifications`);

      // Convert cloud response to our result format
      for (const result of responseData.results) {
        results.push({
          deviceId: result.deviceId,
          success: result.success,
          error: result.error,
          timestamp: new Date().toISOString(),
        });
      }

      return results;
    } catch (error) {
      console.error(`❌ [PushNotificationService] Failed to send notifications:`, error);

      return [
        {
          deviceId: 'cloud-api',
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          timestamp: new Date().toISOString(),
        },
      ];
    }
  }

  /**
   * Send a tool approval notification
   *
   * @param actionable - When true, sends rich notification with full details and action buttons.
   *                     WARNING: Rich notifications are NOT end-to-end encrypted.
   */
  async sendToolApprovalNotification(
    accessToken: string,
    agentId: string,
    agentName: string,
    sessionId: string,
    id: string,
    toolName: string,
    toolReason?: string,
    toolArgs?: string,
    actionable: boolean = false
  ): Promise<PushNotificationDeliveryResult[]> {
    let title: string;
    let body: string;

    if (actionable) {
      // Actionable mode: Include full details (NOT E2E encrypted)
      const lowerFirst = (str: string) => str.charAt(0).toLowerCase() + str.slice(1);
      title = `${agentName} needs approval`;
      body = toolReason ? `${toolName}: ${lowerFirst(toolReason)}` : `Wants to use ${toolName}`;
    } else {
      // Privacy mode: Generic messages only (E2E encrypted content stays in-app)
      title = 'Aglit AI';
      body = 'An agent is asking for your approval';
    }

    const payload: PushNotificationPayload = {
      type: 'tool_approval_required',
      title,
      body,
      actionable,
      category: actionable ? 'tool_approval' : undefined,
      data: {
        agentId,
        agentName,
        sessionId,
        id,
        toolName,
        toolReason,
        toolArgs: actionable ? toolArgs : undefined,
        deepLink: `${APP_SCHEME}://session/${agentId}/${sessionId}`,
      },
    };

    return this.sendToUser(accessToken, payload);
  }

  /**
   * Send a session completed notification
   *
   * @param actionable - When true, sends rich notification with full details and reply capability.
   *                     WARNING: Rich notifications are NOT end-to-end encrypted.
   * @param followUpSuggestions - Optional array of follow-up suggestions to include in actionable notifications.
   * @param imageUrl - Optional URL to an image to display in the notification (visual proof).
   */
  async sendSessionCompletedNotification(
    accessToken: string,
    agentId: string,
    agentName: string,
    sessionId: string,
    finalMessage: string,
    initialUserMessage: string,
    actionable: boolean = false,
    followUpSuggestions?: string[],
    imageUrl?: string
  ): Promise<PushNotificationDeliveryResult[]> {
    let title: string;
    let body: string;

    if (actionable) {
      // Actionable mode: Include full details (NOT E2E encrypted)
      const MAX_TITLE_USER_MSG_LENGTH = 50;
      const truncatedUserMsg =
        initialUserMessage.length > MAX_TITLE_USER_MSG_LENGTH
          ? `${initialUserMessage.slice(0, MAX_TITLE_USER_MSG_LENGTH)}…`
          : initialUserMessage;
      title = `${agentName} responded to "${truncatedUserMsg}"`;
      // For actionable, show more content - iOS can expand notifications
      const MAX_BODY_LENGTH = 500;
      body =
        finalMessage.length > MAX_BODY_LENGTH
          ? `${finalMessage.slice(0, MAX_BODY_LENGTH)}…`
          : finalMessage;
    } else {
      // Privacy mode: Generic messages only (E2E encrypted content stays in-app)
      title = 'Aglit AI';
      body = 'An agent has finished your request';
    }

    // Determine notification category based on number of follow-ups
    // session_reply: basic view/reply, session_reply_1/2/3: includes follow-up buttons
    let category: PushNotificationCategory | undefined;
    if (actionable) {
      const numFollowUps = followUpSuggestions?.length ?? 0;
      if (numFollowUps >= 3) {
        category = 'session_reply_3';
      } else if (numFollowUps === 2) {
        category = 'session_reply_2';
      } else if (numFollowUps === 1) {
        category = 'session_reply_1';
      } else {
        category = 'session_reply';
      }
    }

    const payload: PushNotificationPayload = {
      type: 'session_completed',
      title,
      body,
      actionable,
      category,
      // Include image URL for rich notifications (visual proof)
      ...(actionable && imageUrl ? { imageUrl } : {}),
      data: {
        agentId,
        agentName,
        sessionId,
        finalMessage: actionable ? finalMessage : undefined,
        userMessage: actionable ? initialUserMessage : undefined,
        deepLink: `${APP_SCHEME}://session/${agentId}/${sessionId}`,
        // Include up to 3 follow-up suggestions for actionable notifications
        followUp1: actionable && followUpSuggestions?.[0] ? followUpSuggestions[0] : undefined,
        followUp2: actionable && followUpSuggestions?.[1] ? followUpSuggestions[1] : undefined,
        followUp3: actionable && followUpSuggestions?.[2] ? followUpSuggestions[2] : undefined,
      },
    };

    return this.sendToUser(accessToken, payload);
  }

  /**
   * Send a session error notification
   */
  async sendSessionErrorNotification(
    accessToken: string,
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
        deepLink: `${APP_SCHEME}://session/${agentId}/${sessionId}`,
      },
    };

    return this.sendToUser(accessToken, payload);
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
