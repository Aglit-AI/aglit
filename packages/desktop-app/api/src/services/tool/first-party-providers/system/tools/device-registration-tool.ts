import { callLocalSdkIpc } from '@aglit-ai/sdk';
import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { isInternalAdminEmail } from '../../../../../utils/internal-admin';

type DeviceRegistrationAction = 'get_device_registration_context' | 'register_device';
type RemoteDeviceScopeType = 'company' | 'organization' | 'team';
type CompanyRole = 'company_admin' | 'organization_admin' | 'team_admin' | 'member';

type DeviceRegistrationToolInput = {
  action: DeviceRegistrationAction;
  companyId?: string;
  scopeType?: RemoteDeviceScopeType;
  scopeId?: string;
  organizationId?: string;
  teamId?: string;
  deviceId?: string;
  deviceName?: string;
  tunnelUrl?: string;
  enabled?: boolean;
  includeCompanyOverviews?: boolean;
};

type CompanyMembershipRow = {
  id: string;
  scopeType: RemoteDeviceScopeType;
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
  role: CompanyRole;
  roleLabel?: string;
  updatedAt: string;
};

type CompanyOverview = {
  success?: boolean;
  joinOptions?: {
    organizations?: Array<{ organizationId: string; memberCount: number; isMember: boolean }>;
    teams?: Array<{
      teamId: string;
      organizationId?: string;
      memberCount: number;
      isMember: boolean;
    }>;
  };
  error?: string;
};

type RemoteDeviceRegistrationRecord = {
  registrationType: 'personal' | 'scoped';
  deviceId: string;
  deviceName: string;
  enabled: boolean;
  shared: boolean;
  registeredAt?: string;
  lastUpdated?: string;
  lastSeen?: string;
  scopeType?: RemoteDeviceScopeType;
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  ownerUserId?: string;
  ownerEmail?: string;
};

type AvailableScopeDescriptor = {
  scopeType: RemoteDeviceScopeType;
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
};

type CompanyOverviewEntry = {
  companyId: string;
  overview: CompanyOverview | null;
  error?: string;
};

const trimToUndefined = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const isManagerRole = (role: CompanyRole | string | undefined): boolean =>
  role === 'company_admin' || role === 'organization_admin' || role === 'team_admin';

const pickDefined = <T extends Record<string, unknown>>(value: T): Record<string, unknown> => {
  const output: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (field !== undefined) {
      output[key] = field;
    }
  }
  return output;
};

export class DeviceRegistrationTool extends BaseTool {
  get id(): string {
    return 'device_registration';
  }

  get name(): string {
    return 'device_registration';
  }

  get displayName(): string {
    return 'Device Registration';
  }

  get description(): string {
    return 'Inspect and register remote-access devices for the current user or an allowed company scope.';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    rawArgs: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const args = (rawArgs ?? {}) as DeviceRegistrationToolInput;
    const action = args.action;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: get_device_registration_context, register_device.',
        {
          windowId: 'system',
        }
      );
    }

    try {
      const result =
        action === 'get_device_registration_context'
          ? await this.getRegistrationContext(args)
          : await this.registerDevice(args);
      return this.createSuccessResult(
        {
          action,
          ...(result && typeof result === 'object' ? result : { result }),
        },
        'system',
        `Device registration action "${action}" completed.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Device registration action "${action}" failed: ${message}`, {
        windowId: 'system',
      });
    }
  }

  private async getRegistrationContext(args: DeviceRegistrationToolInput): Promise<unknown> {
    const [userResponse, localStatusResponse, registrationsResponse, rolesResponse] =
      await Promise.all([
        this.requestJson('GET', '/oauth/user'),
        this.requestJson('GET', '/system/remote-user-access'),
        this.requestJson('GET', '/oauth/remote-devices'),
        this.requestJson('GET', '/oauth/company/roles'),
      ]);

    const userEmail = trimToUndefined(
      (userResponse as { user?: { email?: string | null } } | null)?.user?.email ?? undefined
    );
    const normalizedUserEmail = userEmail?.toLowerCase();
    const isAglitEmployee = isInternalAdminEmail(normalizedUserEmail);
    const roles = Array.isArray((rolesResponse as { roles?: unknown[] })?.roles)
      ? ((rolesResponse as { roles: CompanyMembershipRow[] }).roles ?? [])
      : [];
    const manageableCompanyIds = Array.from(
      new Set(
        roles
          .filter(role => isManagerRole(role.role))
          .map(role => trimToUndefined(role.companyId))
          .filter((value): value is string => Boolean(value))
      )
    ).sort((left, right) => left.localeCompare(right));

    const companyOverviewTargets = new Set<string>();
    const requestedCompanyId = trimToUndefined(args.companyId)?.toLowerCase();
    const includeCompanyOverviews = args.includeCompanyOverviews !== false;
    if (requestedCompanyId) {
      companyOverviewTargets.add(requestedCompanyId);
    } else if (includeCompanyOverviews) {
      for (const companyId of manageableCompanyIds) {
        companyOverviewTargets.add(companyId);
      }
    }

    const companyOverviews = await Promise.all(
      Array.from(companyOverviewTargets.values()).map(companyId =>
        this.loadCompanyOverview(companyId)
      )
    );

    return {
      success: true,
      currentUser: {
        email: userEmail ?? null,
        isAglitEmployee,
      },
      localDevice: (localStatusResponse as { status?: unknown })?.status ?? null,
      registrations: ((
        registrationsResponse as { registrations?: RemoteDeviceRegistrationRecord[] }
      )?.registrations ?? []) as RemoteDeviceRegistrationRecord[],
      roles,
      manageableCompanyIds,
      companyOverviews,
      availableScopes: this.deriveAvailableScopes({
        companyOverviews,
        roles,
        isAglitEmployee,
      }),
    };
  }

  private async registerDevice(args: DeviceRegistrationToolInput): Promise<unknown> {
    const scopeType = args.scopeType;
    const localStatusResponse =
      trimToUndefined(args.deviceId) &&
      trimToUndefined(args.deviceName) &&
      trimToUndefined(args.tunnelUrl)
        ? null
        : await this.requestJson('GET', '/system/remote-user-access');
    const localStatus = (localStatusResponse as { status?: Record<string, unknown> } | null)
      ?.status;
    const deviceId = trimToUndefined(args.deviceId) || trimToUndefined(localStatus?.deviceId);
    const deviceName =
      trimToUndefined(args.deviceName) || trimToUndefined(localStatus?.deviceName) || 'This device';
    const tunnelUrl = trimToUndefined(args.tunnelUrl) || trimToUndefined(localStatus?.tunnelUrl);
    const enabled =
      typeof args.enabled === 'boolean' ? args.enabled : localStatus?.enabled !== false;

    if (!deviceId) {
      throw new Error('deviceId is required. Enable Anywhere Access locally or pass deviceId.');
    }
    if (!deviceName) {
      throw new Error('deviceName is required.');
    }
    if (!tunnelUrl) {
      throw new Error(
        'tunnelUrl is required. Enable Anywhere Access locally or pass tunnelUrl explicitly.'
      );
    }

    if (!scopeType) {
      const response = await this.requestJson('POST', '/oauth/remote-devices', {
        deviceId,
        deviceName,
        tunnelUrl,
        enabled,
      });
      return {
        success: true,
        registrationMode: 'personal',
        device: {
          deviceId,
          deviceName,
          tunnelUrl,
          enabled,
        },
        response,
      };
    }

    const companyId = trimToUndefined(args.companyId)?.toLowerCase();
    const organizationId = trimToUndefined(args.organizationId);
    const teamId = trimToUndefined(args.teamId);
    const scopeId =
      trimToUndefined(args.scopeId) ||
      (scopeType === 'company'
        ? companyId
        : scopeType === 'organization'
          ? organizationId
          : teamId);

    if (!companyId) {
      throw new Error('companyId is required for scoped device registration.');
    }
    if (scopeType === 'organization' && !organizationId) {
      throw new Error('organizationId is required for organization scope registration.');
    }
    if (scopeType === 'team' && !organizationId) {
      throw new Error('organizationId is required for team scope registration.');
    }
    if (scopeType === 'team' && !teamId) {
      throw new Error('teamId is required for team scope registration.');
    }
    if (!scopeId) {
      throw new Error('scopeId could not be resolved for scoped device registration.');
    }

    const response = await this.requestJson('POST', '/oauth/remote-devices/scoped', {
      deviceId,
      deviceName,
      tunnelUrl,
      enabled,
      scopeType,
      scopeId,
      companyId,
      ...(organizationId ? { organizationId } : {}),
      ...(teamId ? { teamId } : {}),
    });

    return {
      success: true,
      registrationMode: 'scoped',
      device: {
        deviceId,
        deviceName,
        tunnelUrl,
        enabled,
      },
      scope: {
        scopeType,
        scopeId,
        companyId,
        ...(organizationId ? { organizationId } : {}),
        ...(teamId ? { teamId } : {}),
      },
      response,
    };
  }

  private async loadCompanyOverview(companyId: string): Promise<CompanyOverviewEntry> {
    try {
      const overview = (await this.requestJson(
        'GET',
        `/oauth/company/overview?companyId=${encodeURIComponent(companyId)}&limit=100`
      )) as CompanyOverview;
      return {
        companyId,
        overview,
      };
    } catch (error) {
      return {
        companyId,
        overview: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private deriveAvailableScopes(input: {
    companyOverviews: CompanyOverviewEntry[];
    roles: CompanyMembershipRow[];
    isAglitEmployee: boolean;
  }): AvailableScopeDescriptor[] {
    const result = new Map<string, AvailableScopeDescriptor>();
    const upsert = (value: AvailableScopeDescriptor) => {
      const key = [
        value.scopeType,
        value.scopeId,
        value.companyId,
        value.organizationId ?? '',
        value.teamId ?? '',
      ].join(':');
      result.set(key, value);
    };

    for (const entry of input.companyOverviews) {
      const companyId = entry.companyId;
      const organizations = entry.overview?.joinOptions?.organizations ?? [];
      const teams = entry.overview?.joinOptions?.teams ?? [];
      const companyRoles = input.roles.filter(role => role.companyId === companyId);

      if (input.isAglitEmployee || companyRoles.some(role => role.role === 'company_admin')) {
        upsert({
          scopeType: 'company',
          scopeId: companyId,
          companyId,
        });
        for (const org of organizations) {
          upsert({
            scopeType: 'organization',
            scopeId: org.organizationId,
            companyId,
            organizationId: org.organizationId,
          });
        }
        for (const team of teams) {
          if (!team.organizationId) {
            continue;
          }
          upsert({
            scopeType: 'team',
            scopeId: team.teamId,
            companyId,
            organizationId: team.organizationId,
            teamId: team.teamId,
          });
        }
        continue;
      }

      const organizationAdminIds = new Set<string>();
      const directTeamIds = new Map<string, string | undefined>();
      for (const role of companyRoles) {
        if (role.role === 'organization_admin') {
          const organizationId =
            trimToUndefined(role.organizationId) ||
            (role.scopeType === 'organization' ? trimToUndefined(role.scopeId) : undefined);
          if (organizationId) {
            organizationAdminIds.add(organizationId);
            upsert({
              scopeType: 'organization',
              scopeId: organizationId,
              companyId,
              organizationId,
            });
          }
        }
        if (role.role === 'team_admin') {
          const resolvedTeamId =
            trimToUndefined(role.teamId) ||
            (role.scopeType === 'team' ? trimToUndefined(role.scopeId) : undefined);
          if (resolvedTeamId) {
            directTeamIds.set(resolvedTeamId, trimToUndefined(role.organizationId));
          }
        }
      }

      for (const team of teams) {
        if (team.organizationId && organizationAdminIds.has(team.organizationId)) {
          directTeamIds.set(team.teamId, team.organizationId);
        }
      }

      for (const [teamId, organizationId] of directTeamIds.entries()) {
        if (!organizationId) {
          continue;
        }
        upsert({
          scopeType: 'team',
          scopeId: teamId,
          companyId,
          organizationId,
          teamId,
        });
      }
    }

    return Array.from(result.values()).sort((left, right) => {
      const leftKey = `${left.companyId}:${left.scopeType}:${left.scopeId}`;
      const rightKey = `${right.companyId}:${right.scopeType}:${right.scopeId}`;
      return leftKey.localeCompare(rightKey);
    });
  }

  private async requestJson(
    method: 'GET' | 'POST',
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
        'Local device registration request failed.';
      throw new Error(String(message));
    }

    return payload;
  }
}
