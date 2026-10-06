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
  | 'get_device_metadata';

type AnywhereAccessToolInput = {
  action: AnywhereAccessAction;
};

type AnywhereAccessSettingsResponse = {
  success?: boolean;
  settings?: {
    enableAnywhereAccess?: boolean;
    requireTwoFactor?: boolean;
  };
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
    return 'Inspect and update Anywhere Access settings and local device metadata.';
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
          result = await this.setAnywhereAccessEnabled(true);
          break;
        case 'disable_anywhere_access':
          result = await this.setAnywhereAccessEnabled(false);
          break;
        case 'enable_anywhere_access_two_factor':
          result = await this.setAnywhereAccessTwoFactor(true);
          break;
        case 'disable_anywhere_access_two_factor':
          result = await this.setAnywhereAccessTwoFactor(false);
          break;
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

  private async setAnywhereAccessEnabled(enableAnywhereAccess: boolean): Promise<Record<string, unknown>> {
    const response = (await this.requestJson('PUT', '/system/settings/anywhere-access', {
      enableAnywhereAccess,
    })) as Record<string, unknown>;

    return {
      enabled: enableAnywhereAccess,
      requireTwoFactor:
        typeof response.requireTwoFactor === 'boolean' ? response.requireTwoFactor : undefined,
      publicUrl: typeof response.publicUrl === 'string' ? response.publicUrl : undefined,
      response,
    };
  }

  private async setAnywhereAccessTwoFactor(
    requireTwoFactor: boolean
  ): Promise<Record<string, unknown>> {
    const settings = (await this.requestJson(
      'GET',
      '/system/settings'
    )) as AnywhereAccessSettingsResponse;
    const enableAnywhereAccess = settings.settings?.enableAnywhereAccess === true;

    const response = (await this.requestJson('PUT', '/system/settings/anywhere-access', {
      enableAnywhereAccess,
      requireTwoFactor,
    })) as Record<string, unknown>;

    return {
      enabled: enableAnywhereAccess,
      requireTwoFactor,
      publicUrl: typeof response.publicUrl === 'string' ? response.publicUrl : undefined,
      response,
    };
  }

  private async getDeviceMetadata(): Promise<Record<string, unknown>> {
    const remoteStatus = (await this.requestJson(
      'GET',
      '/system/remote-user-access'
    )) as RemoteUserAccessResponse;
    const status = remoteStatus.status ?? {};
    const localDeviceInfo = getDeviceInfo(
      typeof status.deviceName === 'string' ? status.deviceName : undefined
    );

    return {
      deviceId:
        typeof status.deviceId === 'string' && status.deviceId.trim()
          ? status.deviceId
          : await container.resolve(RemoteAccessService).getRegisteredDeviceId(),
      persistentDeviceIdHash: localDeviceInfo.deviceId,
      deviceName:
        typeof status.deviceName === 'string' && status.deviceName.trim().length > 0
          ? status.deviceName
          : localDeviceInfo.deviceName,
      enabled: status.enabled === true,
      tunnelUrl: typeof status.tunnelUrl === 'string' ? status.tunnelUrl : undefined,
      status,
    };
  }

  private async requestJson(
    method: 'GET' | 'PUT',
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
