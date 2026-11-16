import { EmployeeManagementService } from '../../../../agent/employee-management-service';
import { callLocalSdkIpc } from '@aglit-ai/sdk';
import { container } from 'tsyringe';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { getDeviceInfo, RemoteAccessService } from '../../../../remote/remote-access-service';

type AnywhereAccessAction =
  | 'enable_anywhere_access'
  | 'disable_anywhere_access'
  | 'enable_anywhere_access_two_factor'
  | 'disable_anywhere_access_two_factor'
  | 'get_device_metadata'
  | 'get_ssh_access';

type AnywhereAccessToolInput = {
  action: AnywhereAccessAction;
};

type RemoteUserAccessResponse = {
  success?: boolean;
  status?: {
    enabled?: boolean;
    tunnelUrl?: string;
    deviceId?: string;
    deviceName?: string;
  };
};

export class AnywhereAccessTool extends BaseTool {
  get id(): string {
    return 'anywhere_access';
  }

  get name(): string {
    return 'anywhere_access';
  }

  get displayName(): string {
    return 'Anywhere Access';
  }

  get description(): string {
    return 'Inspect Anywhere Access status and local device metadata. Access changes require local user settings with OS authentication.';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    rawArgs: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<import('@aglit-ai/types').CallToolResult> {
    const args = (rawArgs ?? {}) as AnywhereAccessToolInput;
    const action = args.action;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: enable_anywhere_access, disable_anywhere_access, enable_anywhere_access_two_factor, disable_anywhere_access_two_factor, get_device_metadata.',
        { windowId: 'system' }
      );
    }

    try {
      let result: Record<string, unknown>;
      switch (action) {
        case 'enable_anywhere_access':
        case 'disable_anywhere_access':
          return this.createErrorResult('Change Anywhere Access in local user settings with OS authentication. Remote access uses your signed-in account and device signing.', { windowId: 'system' });
        case 'enable_anywhere_access_two_factor':
        case 'disable_anywhere_access_two_factor':
          return this.createErrorResult('Manage device 2FA in Teams. Changes require one verified device code and acknowledgements from every team device.', { windowId: 'system' });
        case 'get_ssh_access': {
          const allowed = new Set(['action', 'x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score', 'x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image']);
          if (Object.keys(rawArgs).some(key => !allowed.has(key))) throw Error('Unknown SSH discovery input');
          const { FileStorageManager } = await import('../../../../core/file-storage-manager');
          const { sshTunnels } = await import('../../../../remote/ssh-tunnel-service');
          result = await sshTunnels(container.resolve(FileStorageManager)).discovery();
          break;
        }
        case 'get_device_metadata':
          result = await this.getDeviceMetadata();
          break;
        default:
          return this.createErrorResult(`Unsupported action "${String(action)}".`, {
            windowId: 'system',
          });
      }

      return this.createSuccessResult(
        {
          action,
          success: true,
          ...result,
        },
        'system',
        `Anywhere access action "${action}" completed.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Anywhere access action "${action}" failed: ${message}`, {
        windowId: 'system',
      });
    }
  }

  private async getDeviceMetadata(): Promise<Record<string, unknown>> {
    const remoteStatus = (await this.requestJson(
      'GET',
      '/system/remote-user-access'
    )) as RemoteUserAccessResponse;
    const status = remoteStatus.status ?? {};
    if (!status.deviceName?.trim()) throw new Error('Employee profile name unavailable');
    const localDeviceInfo = getDeviceInfo(status.deviceName);

    const employee = await container.resolve(EmployeeManagementService).getInstalledEmployee();
    // Read only the native setup facts through the existing authenticated SDK.
    // Older runtimes may not implement these reads; unavailable is not missing.
    const [native, browser] = await Promise.allSettled([
      this.requestJson('POST', '/computer-use/control', { action: 'status' }),
      this.requestJson('POST', '/computer-use/control', { action: 'browser-status' }),
    ]);
    const nativeStatus = native.status === 'fulfilled' ? native.value as {
      permissions?: { supported?: boolean; screenRecording?: string; accessibility?: string };
    } : undefined;
    const browserStatus = browser.status === 'fulfilled' ? browser.value as {
      installed?: boolean; enabled?: boolean; connected?: boolean; detectionAvailable?: boolean;
    } : undefined;
    return {
      employeeId: employee.id,
      deviceId: await container.resolve(RemoteAccessService).getRegisteredDeviceId(),
      persistentDeviceIdHash: localDeviceInfo.deviceId,
      deviceName: status.deviceName,
      enabled: status.enabled === true,
      tunnelUrl: typeof status.tunnelUrl === 'string' ? status.tunnelUrl : undefined,
      status,
      setup: {
        permissions: nativeStatus?.permissions && {
          supported: nativeStatus.permissions.supported,
          screenRecording: nativeStatus.permissions.screenRecording,
          accessibility: nativeStatus.permissions.accessibility,
        },
        browser: browserStatus && {
          installed: browserStatus.installed, enabled: browserStatus.enabled,
          connected: browserStatus.connected, detectionAvailable: browserStatus.detectionAvailable,
        },
      },
    };
  }

  private async requestJson(
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    body?: Record<string, unknown>
  ): Promise<unknown> {
    const payload = await callLocalSdkIpc({
      method,
      path,
      body: method === 'GET' ? undefined : body,
      headers:
        method === 'GET'
          ? undefined
          : {
              'content-type': 'application/json',
            },
    });

    if (
      payload &&
      typeof payload === 'object' &&
      (payload as { success?: boolean }).success === false
    ) {
      const message =
        (payload as { error?: string; message?: string }).error ||
        (payload as { error?: string; message?: string }).message ||
        'Anywhere access request failed.';
      throw new Error(String(message));
    }

    return payload;
  }
}
