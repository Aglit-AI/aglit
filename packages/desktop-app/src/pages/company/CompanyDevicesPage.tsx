import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { BriefcaseBusiness, Laptop, Lock, Plus, RefreshCw, ShieldX } from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import { makeScopeBadge } from '../../components/ScopeBadge';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  SearchList,
  SearchListLayout,
} from '../../components/layouts';
import { useAuth } from '../../hooks/useAuth';
import { type TypedTFunction, useTypedTranslation } from '../../i18n';

type RemoteDeviceScopeType = 'company' | 'organization' | 'team';
type CompanyRole = 'company_admin' | 'organization_admin' | 'team_admin' | 'member';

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

type CompanyRolesResponse = {
  success?: boolean;
  roles?: CompanyMembershipRow[];
  error?: string;
};

type CompanyOverviewResponse = {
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

type CompanyDeviceRegistrationRecord = {
  registrationType: 'personal' | 'scoped';
  deviceId: string;
  deviceName: string;
  shared?: boolean;
  enabled?: boolean;
  registeredAt?: string;
  lastUpdated?: string;
  lastSeen?: string;
  ownerUserId?: string;
  ownerEmail?: string;
  registeredByUserId?: string;
  registeredByEmail?: string;
  registeredByRole?: 'company_admin' | 'organization_admin' | 'team_admin' | 'aglit_employee';
  scopeType?: RemoteDeviceScopeType;
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

type CompanyDevicesPageMode = 'company' | 'admin-console';

type DeviceRegistrationsForScopeResponse = {
  success?: boolean;
  registrations?: CompanyDeviceRegistrationRecord[];
  error?: string;
};

type WorkspaceSubdomainRegistrationResponse = {
  success?: boolean;
  error?: string;
  url?: string;
};

type WorkspaceSubdomainDeleteResponse = {
  success?: boolean;
  error?: string;
};

type PackageReferenceRecord = {
  id: string;
  slug?: string;
  displayName?: string;
  companyId?: string;
  companyName?: string;
  scopeType?: RemoteDeviceScopeType;
  scopeId?: string;
  organizationId?: string;
  teamId?: string;
  packageRoot?: string;
  sourcePath?: string;
};

type PackageReferencesResponse = {
  success?: boolean;
  references?: PackageReferenceRecord[];
  error?: string;
};

type PublishReferenceResponse = {
  success?: boolean;
  error?: string;
  reference?: PackageReferenceRecord;
  publishedReference?: {
    id?: string;
    scopeType?: RemoteDeviceScopeType;
    scopeId?: string;
    slug?: string;
    displayName?: string;
  };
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
  overview: CompanyOverviewResponse | null;
};

interface CompanyDeviceListItem extends BaseListItem {
  kind: 'device';
  device: CompanyDeviceRegistrationRecord;
  scope: AvailableScopeDescriptor;
}

const inputClassName =
  'w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none transition focus:border-sky-400';

const getWorkspaceSubdomainApiBase = (): string => {
  if (typeof window !== 'undefined') {
    const { protocol, hostname } = window.location;
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return `${protocol}//localhost:8787/api`;
    }
  }
  return 'https://app.aglit.ai/api';
};

const getWorkspaceSubdomainAccessToken = (): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }
  const userDataCookie = document.cookie
    .split(';')
    .map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith('user_data='));
  if (!userDataCookie) {
    return null;
  }
  try {
    const rawValue = userDataCookie.slice('user_data='.length);
    const parsed = JSON.parse(decodeURIComponent(rawValue)) as { access_token?: unknown };
    return typeof parsed.access_token === 'string' && parsed.access_token.trim().length > 0
      ? parsed.access_token.trim()
      : null;
  } catch {
    return null;
  }
};

const trimToUndefined = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const isManagerRole = (role: CompanyRole | undefined): boolean =>
  role === 'company_admin' || role === 'organization_admin' || role === 'team_admin';

const formatDateTime = (value?: string | null): string => {
  if (!value) {
    return '—';
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  } catch {
    return value;
  }
};

const InfoRow = ({ label, value }: { label: string; value: ReactNode }) => (
  <div>
    <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">{label}</p>
    <p className="mt-1 text-sm font-medium text-slate-100">{value}</p>
  </div>
);

const buildScopeKey = (scope: AvailableScopeDescriptor): string =>
  [
    scope.companyId,
    scope.scopeType,
    scope.scopeId,
    scope.organizationId ?? '',
    scope.teamId ?? '',
  ].join('::');

const buildScopeLabel = (scope: AvailableScopeDescriptor, t: TypedTFunction): string => {
  if (scope.scopeType === 'company') {
    return t('security.companyDevices.scopeLabelCompany', { companyId: scope.companyId });
  }
  if (scope.scopeType === 'organization') {
    return t('security.companyDevices.scopeLabelOrganization', {
      companyId: scope.companyId,
      scopeId: scope.scopeId,
    });
  }
  return t('security.companyDevices.scopeLabelTeam', {
    companyId: scope.companyId,
    organizationId: scope.organizationId || t('security.companyDevices.unknownOrganization'),
    scopeId: scope.scopeId,
  });
};

const buildScopeSummary = (scope: AvailableScopeDescriptor, t: TypedTFunction): string => {
  if (scope.scopeType === 'company') {
    return t('security.companyDevices.scopeSummaryCompany', { companyId: scope.companyId });
  }
  if (scope.scopeType === 'organization') {
    return t('security.companyDevices.scopeSummaryOrganization', { scopeId: scope.scopeId });
  }
  return t('security.companyDevices.scopeSummaryTeam', { scopeId: scope.scopeId });
};

const buildScopeTag = (
  scope: AvailableScopeDescriptor
): NonNullable<BaseListItem['tags']>[number] => {
  if (scope.scopeType === 'company') {
    return {
      id: `scope-company:${scope.companyId}`,
      name: makeScopeBadge('company', scope.companyId),
    };
  }
  if (scope.scopeType === 'organization') {
    return {
      id: `scope-org:${scope.scopeId}`,
      name: makeScopeBadge('org', scope.scopeId),
    };
  }
  return {
    id: `scope-team:${scope.scopeId}`,
    name: makeScopeBadge('team', scope.scopeId),
  };
};

const buildDeviceDescription = (
  device: CompanyDeviceRegistrationRecord,
  fallbackText: string
): string => {
  const registrationLabel =
    device.registrationType === 'personal' ? 'Personal registration' : 'Shared override';
  const parts = [device.ownerEmail, device.registeredByEmail].filter(
    (value, index, array): value is string => Boolean(value) && array.indexOf(value) === index
  );
  return parts.length > 0
    ? [registrationLabel, ...parts].join(' · ')
    : registrationLabel || fallbackText;
};

const deriveVisibleCompanyIds = (input: {
  roles: CompanyMembershipRow[];
  isAglitEmployee: boolean;
  normalizedUserEmail: string;
}): string[] => {
  const ids = new Set<string>();
  for (const role of input.roles) {
    ids.add(role.companyId.trim().toLowerCase());
  }
  if (input.isAglitEmployee) {
    const [, emailDomain = ''] = input.normalizedUserEmail.split('@');
    if (emailDomain.trim()) {
      ids.add(emailDomain.trim().toLowerCase());
    }
  }
  return Array.from(ids.values()).sort((left, right) => left.localeCompare(right));
};

const deriveManageableCompanyIds = (input: {
  roles: CompanyMembershipRow[];
  isAglitEmployee: boolean;
  normalizedUserEmail: string;
}): string[] => {
  const ids = new Set<string>();
  for (const role of input.roles) {
    if (isManagerRole(role.role)) {
      ids.add(role.companyId.trim().toLowerCase());
    }
  }
  if (input.isAglitEmployee) {
    const [, emailDomain = ''] = input.normalizedUserEmail.split('@');
    if (emailDomain.trim()) {
      ids.add(emailDomain.trim().toLowerCase());
    }
  }
  return Array.from(ids.values()).sort((left, right) => left.localeCompare(right));
};

const deriveAvailableScopes = (input: {
  companyOverviews: CompanyOverviewEntry[];
  roles: CompanyMembershipRow[];
  isAglitEmployee: boolean;
}): AvailableScopeDescriptor[] => {
  const result = new Map<string, AvailableScopeDescriptor>();

  const upsert = (scope: AvailableScopeDescriptor) => {
    result.set(buildScopeKey(scope), scope);
  };

  for (const entry of input.companyOverviews) {
    const companyId = entry.companyId;
    const organizations = entry.overview?.joinOptions?.organizations ?? [];
    const teams = entry.overview?.joinOptions?.teams ?? [];
    const companyRoles = input.roles.filter(role => role.companyId === companyId);

    if (input.isAglitEmployee || companyRoles.length > 0) {
      upsert({
        scopeType: 'company',
        scopeId: companyId,
        companyId,
      });
    }

    if (input.isAglitEmployee || companyRoles.some(role => role.role === 'company_admin')) {
      for (const organization of organizations) {
        upsert({
          scopeType: 'organization',
          scopeId: organization.organizationId,
          companyId,
          organizationId: organization.organizationId,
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
        const teamId =
          trimToUndefined(role.teamId) ||
          (role.scopeType === 'team' ? trimToUndefined(role.scopeId) : undefined);
        if (teamId) {
          directTeamIds.set(teamId, trimToUndefined(role.organizationId));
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
};

const buildDeviceItems = (
  devicesByScopeKey: Record<string, CompanyDeviceRegistrationRecord[]>,
  scopes: AvailableScopeDescriptor[],
  fallbackDescription: string
): CompanyDeviceListItem[] =>
  scopes.flatMap(scope => {
    const scopeKey = buildScopeKey(scope);
    const devices = devicesByScopeKey[scopeKey] ?? [];
    const preferredDevices = new Map<string, CompanyDeviceRegistrationRecord>();
    for (const device of devices) {
      const deviceKey = `${device.ownerUserId ?? device.ownerEmail ?? 'owner'}:${device.deviceId}`;
      const existing = preferredDevices.get(deviceKey);
      if (!existing) {
        preferredDevices.set(deviceKey, device);
        continue;
      }
      if (existing.registrationType === 'personal' && device.registrationType === 'scoped') {
        preferredDevices.set(deviceKey, device);
      }
    }
    return Array.from(preferredDevices.values()).map(device => ({
      id: `scope-device:${scopeKey}:${device.registrationType}:${device.ownerUserId ?? device.ownerEmail ?? 'owner'}:${device.deviceId}`,
      name: device.deviceName,
      description: buildDeviceDescription(device, fallbackDescription),
      createdAt: device.registeredAt || device.lastUpdated || device.lastSeen || '',
      lastUsed: device.lastSeen || device.lastUpdated || device.registeredAt,
      isActive: device.enabled !== false,
      icon: <Laptop className="h-5 w-5 text-slate-300" />,
      tags: [buildScopeTag(scope)],
      kind: 'device',
      device,
      scope,
    }));
  });

function CompanyDeviceOverviewTab({ item }: { item: CompanyDeviceListItem }) {
  const { t } = useTypedTranslation();
  const device = item.device;
  const scope = item.scope;

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title={t('security.companyDevices.sharedOverrideTitle')}
        description={t('security.companyDevices.sharedOverrideDescription')}
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-lg font-semibold text-blue-100">
            <Laptop className="h-5 w-5 text-blue-300" />
            <span>{device.deviceName}</span>
          </div>
          <div className="rounded-2xl border border-slate-800/60 bg-slate-950/60 p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <InfoRow
                label={t('security.companyDevices.registrationType')}
                value={
                  device.registrationType === 'personal'
                    ? t('security.companyDevices.personalRegistration')
                    : t('security.companyDevices.scopedShare')
                }
              />
              <InfoRow label={t('security.companyDevices.deviceId')} value={device.deviceId} />
              <InfoRow
                label={t('security.companyDevices.status')}
                value={
                  device.enabled === false
                    ? t('security.companyDevices.disabled')
                    : t('security.companyDevices.enabled')
                }
              />
              <InfoRow
                label={t('security.companyDevices.owner')}
                value={device.ownerEmail || '—'}
              />
              <InfoRow
                label={t('security.companyDevices.registeredBy')}
                value={device.registeredByEmail || '—'}
              />
              <InfoRow
                label={t('security.companyDevices.roleUsed')}
                value={device.registeredByRole || '—'}
              />
              <InfoRow
                label={t('security.companyDevices.scope')}
                value={buildScopeSummary(scope, t)}
              />
              <InfoRow label={t('security.companyDevices.company')} value={scope.companyId} />
              {scope.organizationId ? (
                <InfoRow
                  label={t('security.companyDevices.organization')}
                  value={scope.organizationId}
                />
              ) : null}
              {scope.teamId ? (
                <InfoRow label={t('security.companyDevices.team')} value={scope.teamId} />
              ) : null}
            </div>
          </div>
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('security.companyDevices.timelineTitle')}
        description={t('security.companyDevices.timelineDescription')}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <InfoRow
            label={t('security.companyDevices.registered')}
            value={formatDateTime(device.registeredAt)}
          />
          <InfoRow
            label={t('security.companyDevices.updated')}
            value={formatDateTime(device.lastUpdated)}
          />
          <InfoRow
            label={t('security.companyDevices.lastSeen')}
            value={formatDateTime(device.lastSeen)}
          />
        </div>
      </DetailSectionCard>
    </div>
  );
}

function CompanyDevicesPageContent({
  mode,
  canAccessCompanyDevicesPage = false,
}: {
  mode: CompanyDevicesPageMode;
  canAccessCompanyDevicesPage?: boolean;
}) {
  const { t } = useTypedTranslation();
  const { user } = useAuth();
  const normalizedUserEmail =
    typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  const isAglitEmployee = normalizedUserEmail.endsWith('@aglit.ai');
  const employeeOverrideEnabled = mode === 'admin-console' && isAglitEmployee;

  const [companyRoles, setCompanyRoles] = useState<CompanyMembershipRow[]>([]);
  const [companyOverviewsByCompany, setCompanyOverviewsByCompany] = useState<
    Record<string, CompanyOverviewResponse | null>
  >({});
  const [devicesByScopeKey, setDevicesByScopeKey] = useState<
    Record<string, CompanyDeviceRegistrationRecord[]>
  >({});
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [rolesLoaded, setRolesLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [registerDialogOpen, setRegisterDialogOpen] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [registerBusy, setRegisterBusy] = useState(false);
  const [revokingScopeKey, setRevokingScopeKey] = useState<string | null>(null);
  const [deviceIdDraft, setDeviceIdDraft] = useState('');
  const [deviceNameDraft, setDeviceNameDraft] = useState('');
  const [tunnelUrlDraft, setTunnelUrlDraft] = useState('');
  const [ownerEmailDraft, setOwnerEmailDraft] = useState('');
  const [registerScopeKey, setRegisterScopeKey] = useState('');
  const [workspaceUrlDialogOpen, setWorkspaceUrlDialogOpen] = useState(false);
  const [workspaceIdDraft, setWorkspaceIdDraft] = useState('');
  const [workspaceDeviceIdDraft, setWorkspaceDeviceIdDraft] = useState('');
  const [workspaceSubdomainDraft, setWorkspaceSubdomainDraft] = useState('');
  const [workspaceUrlResult, setWorkspaceUrlResult] = useState<string | null>(null);
  const [workspaceUrlError, setWorkspaceUrlError] = useState<string | null>(null);
  const [workspaceUrlRegisterBusy, setWorkspaceUrlRegisterBusy] = useState(false);
  const [workspaceUrlDeleteBusy, setWorkspaceUrlDeleteBusy] = useState(false);
  const [publishWorkspaceDialogOpen, setPublishWorkspaceDialogOpen] = useState(false);
  const [publishWorkspaceBusy, setPublishWorkspaceBusy] = useState(false);
  const [publishWorkspaceError, setPublishWorkspaceError] = useState<string | null>(null);
  const [publishWorkspaceResult, setPublishWorkspaceResult] = useState<string | null>(null);
  const [publishWorkspaceId, setPublishWorkspaceId] = useState('');
  const [availableWorkspaceReferences, setAvailableWorkspaceReferences] = useState<
    PackageReferenceRecord[]
  >([]);

  const visibleCompanyIds = useMemo(
    () =>
      deriveVisibleCompanyIds({
        roles: companyRoles,
        isAglitEmployee: employeeOverrideEnabled,
        normalizedUserEmail,
      }),
    [companyRoles, employeeOverrideEnabled, normalizedUserEmail]
  );

  const manageableCompanyIds = useMemo(
    () =>
      deriveManageableCompanyIds({
        roles: companyRoles,
        isAglitEmployee: employeeOverrideEnabled,
        normalizedUserEmail,
      }),
    [companyRoles, employeeOverrideEnabled, normalizedUserEmail]
  );

  const availableScopes = useMemo(() => {
    const overviews = visibleCompanyIds.map(companyId => ({
      companyId,
      overview: companyOverviewsByCompany[companyId] ?? null,
    }));
    return deriveAvailableScopes({
      companyOverviews: overviews,
      roles: companyRoles,
      isAglitEmployee: employeeOverrideEnabled,
    });
  }, [companyOverviewsByCompany, companyRoles, employeeOverrideEnabled, visibleCompanyIds]);

  const manageableScopes = useMemo(() => {
    const overviews = manageableCompanyIds.map(companyId => ({
      companyId,
      overview: companyOverviewsByCompany[companyId] ?? null,
    }));
    return deriveAvailableScopes({
      companyOverviews: overviews,
      roles: companyRoles,
      isAglitEmployee: employeeOverrideEnabled,
    });
  }, [companyOverviewsByCompany, companyRoles, employeeOverrideEnabled, manageableCompanyIds]);

  const manageableScopeKeys = useMemo(
    () => new Set(manageableScopes.map(scope => buildScopeKey(scope))),
    [manageableScopes]
  );

  const canManageAnyScope = manageableScopes.length > 0;
  const pageTitle =
    mode === 'admin-console'
      ? t('security.companyDevices.consoleTitle')
      : t('security.companyDevices.title');
  const pageDescription = canManageAnyScope
    ? t('security.companyDevices.pageDescription', {
        scopeCount: availableScopes.length,
        companyCount: visibleCompanyIds.length,
      })
    : t('builder.companyDevices.description');

  const listItems = useMemo(
    () =>
      buildDeviceItems(
        devicesByScopeKey,
        availableScopes,
        t('security.companyDevices.sharedDeviceDescription')
      ),
    [availableScopes, devicesByScopeKey, t]
  );

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return listItems.filter(item => {
      if (activeFilter === 'enabled' && item.device.enabled === false) {
        return false;
      }
      if (activeFilter === 'disabled' && item.device.enabled !== false) {
        return false;
      }
      if (!query) {
        return true;
      }
      const haystack = [
        item.name,
        item.description,
        item.device.deviceId,
        item.device.ownerEmail,
        item.device.registeredByEmail,
        item.scope.companyId,
        item.scope.organizationId,
        item.scope.teamId,
        item.scope.scopeId,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [activeFilter, listItems, searchQuery]);

  const filteredSections = useMemo(
    () =>
      availableScopes.map(scope => {
        const scopeKey = buildScopeKey(scope);
        return {
          id: scopeKey,
          label: buildScopeLabel(scope, t),
          description: t('security.companyDevices.scopeDescriptionCount', {
            count: devicesByScopeKey[scopeKey]?.length ?? 0,
          }),
          items: filteredItems.filter(item => buildScopeKey(item.scope) === scopeKey),
        };
      }),
    [availableScopes, devicesByScopeKey, filteredItems, t]
  );

  const selectedItem = useMemo(
    () => listItems.find(item => item.id === selectedItemId) ?? null,
    [listItems, selectedItemId]
  );

  const selectedRegisterScope = useMemo(
    () =>
      manageableScopes.find(scope => buildScopeKey(scope) === registerScopeKey) ??
      manageableScopes[0] ??
      null,
    [manageableScopes, registerScopeKey]
  );

  useEffect(() => {
    if (selectedItemId && !listItems.some(item => item.id === selectedItemId)) {
      setSelectedItemId(null);
    }
  }, [listItems, selectedItemId]);

  useEffect(() => {
    if (!manageableScopes.length) {
      setRegisterScopeKey('');
      return;
    }
    if (
      !registerScopeKey ||
      !manageableScopes.some(scope => buildScopeKey(scope) === registerScopeKey)
    ) {
      setRegisterScopeKey(buildScopeKey(manageableScopes[0]));
    }
  }, [manageableScopes, registerScopeKey]);

  const fetchCompanyRoles = useCallback(async (): Promise<CompanyMembershipRow[]> => {
    const response = await typedApi.call<CompanyRolesResponse>({
      method: 'GET',
      path: '/oauth/company/roles',
    });
    if (!response?.success) {
      throw new Error(response?.error || t('security.companyDevices.failedCompanyRoles'));
    }
    return Array.isArray(response.roles) ? response.roles : [];
  }, []);

  const fetchCompanyOverviews = useCallback(
    async (companyIds: string[]): Promise<CompanyOverviewEntry[]> => {
      const entries = await Promise.all(
        companyIds.map(async companyId => {
          try {
            const response = await typedApi.call<CompanyOverviewResponse>({
              method: 'GET',
              path: `/oauth/company/overview?companyId=${encodeURIComponent(companyId)}&limit=50`,
            });
            if (!response?.success) {
              throw new Error(
                response?.error || t('security.companyDevices.failedCompanyOverview')
              );
            }
            return {
              companyId,
              overview: response,
            };
          } catch (err) {
            console.error('Failed to load company overview:', companyId, err);
            return {
              companyId,
              overview: null,
            };
          }
        })
      );
      return entries;
    },
    []
  );

  const fetchScopedDevices = useCallback(
    async (
      scopes: AvailableScopeDescriptor[]
    ): Promise<Record<string, CompanyDeviceRegistrationRecord[]>> => {
      const entries = await Promise.all(
        scopes.map(async scope => {
          try {
            const query = new URLSearchParams({
              scopeType: scope.scopeType,
              scopeId: scope.scopeId,
              companyId: scope.companyId,
            });
            if (scope.organizationId) {
              query.set('organizationId', scope.organizationId);
            }
            if (scope.teamId) {
              query.set('teamId', scope.teamId);
            }

            const response = await typedApi.call<DeviceRegistrationsForScopeResponse>({
              method: 'GET',
              path: `/oauth/company/devices/registrations?${query.toString()}`,
            });
            if (!response?.success) {
              throw new Error(response?.error || t('security.companyDevices.failedScopedDevices'));
            }
            return [
              buildScopeKey(scope),
              Array.isArray(response.registrations) ? response.registrations : [],
            ] as const;
          } catch (error) {
            console.error('Failed to load scoped device registrations:', scope, error);
            return [buildScopeKey(scope), []] as const;
          }
        })
      );

      return Object.fromEntries(entries);
    },
    []
  );

  const refreshAllData = useCallback(async () => {
    setLoading(true);
    try {
      const roles = await fetchCompanyRoles();
      setCompanyRoles(roles);

      const companyIds = deriveVisibleCompanyIds({
        roles,
        isAglitEmployee: employeeOverrideEnabled,
        normalizedUserEmail,
      });
      const overviewEntries = await fetchCompanyOverviews(companyIds);
      setCompanyOverviewsByCompany(
        Object.fromEntries(overviewEntries.map(entry => [entry.companyId, entry.overview]))
      );

      const scopes = deriveAvailableScopes({
        companyOverviews: overviewEntries,
        roles,
        isAglitEmployee: employeeOverrideEnabled,
      });
      const nextDevicesByScopeKey =
        scopes.length > 0
          ? await fetchScopedDevices(scopes)
          : ({} as Record<string, CompanyDeviceRegistrationRecord[]>);
      setDevicesByScopeKey(nextDevicesByScopeKey);
      setError(null);
    } catch (err) {
      console.error('Failed to load company devices page:', err);
      setDevicesByScopeKey({});
      setCompanyOverviewsByCompany({});
      setError(err instanceof Error ? err.message : t('security.companyDevices.failedLoad'));
    } finally {
      setRolesLoaded(true);
      setLoading(false);
    }
  }, [
    fetchCompanyOverviews,
    fetchCompanyRoles,
    fetchScopedDevices,
    employeeOverrideEnabled,
    normalizedUserEmail,
  ]);

  useEffect(() => {
    void refreshAllData();
  }, [refreshAllData]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshAllData();
    } finally {
      setRefreshing(false);
    }
  }, [refreshAllData]);

  const handleRegisterDevice = useCallback(async () => {
    if (!selectedRegisterScope) {
      setRegisterError(t('security.companyDevices.noManageableScope'));
      return;
    }

    const trimmedDeviceId = deviceIdDraft.trim();
    const trimmedDeviceName = deviceNameDraft.trim();
    const trimmedTunnelUrl = tunnelUrlDraft.trim();
    if (!trimmedDeviceId || !trimmedDeviceName || !trimmedTunnelUrl) {
      setRegisterError(t('security.companyDevices.registerRequiredFields'));
      return;
    }

    setRegisterBusy(true);
    setRegisterError(null);
    try {
      const response = await typedApi.call<{ success?: boolean; error?: string }>({
        method: 'POST',
        path: '/oauth/company/devices/scoped',
        body: {
          deviceId: trimmedDeviceId,
          deviceName: trimmedDeviceName,
          tunnelUrl: trimmedTunnelUrl,
          scopeType: selectedRegisterScope.scopeType,
          scopeId: selectedRegisterScope.scopeId,
          companyId: selectedRegisterScope.companyId,
          organizationId: selectedRegisterScope.organizationId,
          teamId: selectedRegisterScope.teamId,
        },
      });
      if (!response?.success) {
        throw new Error(response?.error || t('security.companyDevices.failedRegister'));
      }

      setDeviceIdDraft('');
      setDeviceNameDraft('');
      setTunnelUrlDraft('');
      setOwnerEmailDraft('');
      setRegisterDialogOpen(false);
      await refreshAllData();
    } catch (err) {
      console.error('Failed to register device override:', err);
      setRegisterError(
        err instanceof Error ? err.message : t('security.companyDevices.failedRegister')
      );
    } finally {
      setRegisterBusy(false);
    }
  }, [
    deviceIdDraft,
    deviceNameDraft,
    employeeOverrideEnabled,
    ownerEmailDraft,
    refreshAllData,
    selectedRegisterScope,
    tunnelUrlDraft,
  ]);

  const handleRevokeDevice = useCallback(
    async (item: CompanyDeviceListItem) => {
      if (item.device.registrationType !== 'scoped' || !canManageAnyScope) {
        return;
      }
      const scope = item.scope;
      const confirmed =
        typeof window === 'undefined'
          ? true
          : window.confirm(
              t('security.companyDevices.revokeConfirm', {
                deviceId: item.device.deviceId,
                scopeId: scope.scopeId,
              })
            );
      if (!confirmed) {
        return;
      }

      const scopeKey = buildScopeKey(scope);
      setRevokingScopeKey(scopeKey);
      try {
        const query = new URLSearchParams({
          deviceId: item.device.deviceId,
          scopeType: scope.scopeType,
          scopeId: scope.scopeId,
          companyId: scope.companyId,
        });
        if (scope.organizationId) {
          query.set('organizationId', scope.organizationId);
        }
        if (scope.teamId) {
          query.set('teamId', scope.teamId);
        }

        const response = await typedApi.call<{ success?: boolean; error?: string }>({
          method: 'DELETE',
          path: `/oauth/company/devices/scoped?${query.toString()}`,
        });
        if (!response?.success) {
          throw new Error(response?.error || t('security.companyDevices.failedRevoke'));
        }
        await refreshAllData();
      } catch (err) {
        console.error('Failed to revoke device share:', err);
        setError(err instanceof Error ? err.message : t('security.companyDevices.failedRevoke'));
      } finally {
        setRevokingScopeKey(null);
      }
    },
    [canManageAnyScope, refreshAllData, t]
  );

  const handleRegisterWorkspaceUrl = useCallback(async () => {
    const trimmedWorkspaceId = workspaceIdDraft.trim();
    const trimmedDeviceId = workspaceDeviceIdDraft.trim();
    const trimmedSubdomain = workspaceSubdomainDraft.trim().toLowerCase();

    if (!trimmedWorkspaceId || !trimmedDeviceId || !trimmedSubdomain) {
      setWorkspaceUrlError(t('security.companyDevices.workspaceUrlRequiredFields'));
      return;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const accessToken = getWorkspaceSubdomainAccessToken();
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    setWorkspaceUrlRegisterBusy(true);
    setWorkspaceUrlError(null);
    try {
      const response = await fetch(
        `${getWorkspaceSubdomainApiBase()}/subdomains/register-workspace`,
        {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            workspaceId: trimmedWorkspaceId,
            deviceId: trimmedDeviceId,
            subdomain: trimmedSubdomain,
          }),
        }
      );
      const payload =
        ((await response.json().catch(() => ({}))) as WorkspaceSubdomainRegistrationResponse) ?? {};
      if (!response.ok || !payload.success || !payload.url) {
        throw new Error(payload.error || t('security.companyDevices.workspaceUrlRegisterFailed'));
      }
      setWorkspaceUrlResult(payload.url);
    } catch (err) {
      setWorkspaceUrlError(
        err instanceof Error ? err.message : t('security.companyDevices.workspaceUrlRegisterFailed')
      );
    } finally {
      setWorkspaceUrlRegisterBusy(false);
    }
  }, [t, workspaceDeviceIdDraft, workspaceIdDraft, workspaceSubdomainDraft]);

  const handleDeleteWorkspaceUrl = useCallback(async () => {
    const trimmedWorkspaceId = workspaceIdDraft.trim();
    if (!trimmedWorkspaceId) {
      setWorkspaceUrlError(t('security.companyDevices.workspaceUrlWorkspaceIdRequired'));
      return;
    }

    const headers: Record<string, string> = {};
    const accessToken = getWorkspaceSubdomainAccessToken();
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    setWorkspaceUrlDeleteBusy(true);
    setWorkspaceUrlError(null);
    try {
      const response = await fetch(
        `${getWorkspaceSubdomainApiBase()}/subdomains/unregister-workspace/${encodeURIComponent(trimmedWorkspaceId)}`,
        {
          method: 'DELETE',
          credentials: 'include',
          headers,
        }
      );
      const payload =
        ((await response.json().catch(() => ({}))) as WorkspaceSubdomainDeleteResponse) ?? {};
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || t('security.companyDevices.workspaceUrlDeleteFailed'));
      }
      setWorkspaceUrlResult(null);
    } catch (err) {
      setWorkspaceUrlError(
        err instanceof Error ? err.message : t('security.companyDevices.workspaceUrlDeleteFailed')
      );
    } finally {
      setWorkspaceUrlDeleteBusy(false);
    }
  }, [t, workspaceIdDraft]);

  const loadAvailableWorkspaceReferences = useCallback(async () => {
    const response = await typedApi.call<PackageReferencesResponse>({
      method: 'GET',
      path: '/system/package-resources/references',
    });
    if (!response?.success) {
      throw new Error(response?.error || t('security.companyDevices.workspacePublishLoadFailed'));
    }
    const references = Array.isArray(response.references) ? response.references : [];
    return references
      .filter(reference => typeof reference.id === 'string' && reference.id.trim().length > 0)
      .sort((left, right) => {
        const leftLabel = (left.displayName || left.slug || left.id).toLowerCase();
        const rightLabel = (right.displayName || right.slug || right.id).toLowerCase();
        return leftLabel.localeCompare(rightLabel);
      });
  }, [t]);

  const handleOpenPublishWorkspaceDialog = useCallback(async () => {
    setPublishWorkspaceError(null);
    setPublishWorkspaceResult(null);
    setPublishWorkspaceBusy(true);
    try {
      const references = await loadAvailableWorkspaceReferences();
      setAvailableWorkspaceReferences(references);
      const meridianReference =
        references.find(reference => reference.companyId?.trim().toLowerCase() === 'meridian.ai') ??
        references.find(
          reference => reference.slug?.trim().toLowerCase() === 'meridian-ai-aglit'
        ) ??
        references[0] ??
        null;
      setPublishWorkspaceId(meridianReference?.id ?? '');
      setPublishWorkspaceDialogOpen(true);
    } catch (err) {
      setPublishWorkspaceError(
        err instanceof Error ? err.message : t('security.companyDevices.workspacePublishLoadFailed')
      );
    } finally {
      setPublishWorkspaceBusy(false);
    }
  }, [loadAvailableWorkspaceReferences, t]);

  const handlePublishWorkspaceReference = useCallback(async () => {
    const referenceId = publishWorkspaceId.trim();
    if (!referenceId) {
      setPublishWorkspaceError(t('security.companyDevices.workspacePublishReferenceRequired'));
      return;
    }

    const selectedReference =
      availableWorkspaceReferences.find(reference => reference.id === referenceId) ?? null;
    const companyId =
      trimToUndefined(selectedReference?.companyId) ||
      trimToUndefined(selectedReference?.scopeId) ||
      trimToUndefined(selectedReference?.companyName) ||
      '';

    if (!companyId) {
      setPublishWorkspaceError(t('security.companyDevices.workspacePublishCompanyRequired'));
      return;
    }

    setPublishWorkspaceBusy(true);
    setPublishWorkspaceError(null);
    try {
      const response = await typedApi.call<PublishReferenceResponse>({
        method: 'POST',
        path: `/system/package-resources/references/${encodeURIComponent(referenceId)}/publish`,
        body: {
          scopeType: 'company',
          scopeId: companyId,
          companyId,
          companyName: selectedReference?.companyName,
        },
      });
      if (!response?.success) {
        throw new Error(response?.error || t('security.companyDevices.workspacePublishFailed'));
      }
      setPublishWorkspaceResult(
        t('security.companyDevices.workspacePublishSuccess', {
          workspace:
            selectedReference?.displayName ||
            selectedReference?.slug ||
            selectedReference?.id ||
            referenceId,
          companyId,
        })
      );
      await refreshAllData();
    } catch (err) {
      setPublishWorkspaceError(
        err instanceof Error ? err.message : t('security.companyDevices.workspacePublishFailed')
      );
    } finally {
      setPublishWorkspaceBusy(false);
    }
  }, [availableWorkspaceReferences, publishWorkspaceId, refreshAllData, t]);

  const filters = useMemo<FilterPill[]>(
    () => [
      { id: 'all', label: t('security.companyDevices.all'), count: listItems.length },
      {
        id: 'enabled',
        label: t('security.companyDevices.enabled'),
        count: listItems.filter(item => item.device.enabled !== false).length,
      },
      {
        id: 'disabled',
        label: t('security.companyDevices.disabled'),
        count: listItems.filter(item => item.device.enabled === false).length,
      },
    ],
    [listItems, t]
  );

  const detailActions = useMemo<ActionConfig[]>(() => {
    if (
      !selectedItem ||
      selectedItem.device.registrationType !== 'scoped' ||
      !canManageAnyScope ||
      !manageableScopeKeys.has(buildScopeKey(selectedItem.scope))
    ) {
      return [];
    }
    const selectedScopeKey = buildScopeKey(selectedItem.scope);
    return [
      {
        id: 'revoke-device-share',
        label: t('security.companyDevices.revokeSharedStatus'),
        variant: 'secondary',
        disabled: revokingScopeKey !== null && revokingScopeKey !== selectedScopeKey,
        loading: revokingScopeKey === selectedScopeKey,
        onClick: () => void handleRevokeDevice(selectedItem),
      },
    ];
  }, [
    canManageAnyScope,
    handleRevokeDevice,
    manageableScopeKeys,
    revokingScopeKey,
    selectedItem,
    t,
  ]);

  const detailTabs = useMemo(() => {
    if (!selectedItem) {
      return [];
    }
    return [
      {
        id: 'overview',
        label: t('security.companyDevices.overviewDetails'),
        component: CompanyDeviceOverviewTab,
      },
    ];
  }, [selectedItem]);

  if (!rolesLoaded && loading) {
    return (
      <div className="flex h-full items-center justify-center px-6 py-10">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-500 border-t-transparent" />
      </div>
    );
  }

  if (mode === 'company' && !canAccessCompanyDevicesPage) {
    return (
      <div className="flex h-full items-center justify-center px-6 py-10">
        <DetailSectionCard
          title={pageTitle}
          titleIcon={<ShieldX className="h-4 w-4 text-rose-300" />}
          description={t('security.companyDevices.enterpriseDescription')}
          className="max-w-xl"
        >
          <p className="text-sm text-slate-300">{t('security.companyDevices.enterpriseBody')}</p>
        </DetailSectionCard>
      </div>
    );
  }

  if (mode === 'admin-console' && !isAglitEmployee) {
    return (
      <div className="flex h-full items-center justify-center px-6 py-10">
        <DetailSectionCard
          title={pageTitle}
          titleIcon={<ShieldX className="h-4 w-4 text-rose-300" />}
          description={t('security.companyDevices.restrictedDescription')}
          className="max-w-xl"
        >
          <p className="text-sm text-slate-300">{t('security.companyDevices.restrictedBody')}</p>
        </DetailSectionCard>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedItemId} onBack={() => setSelectedItemId(null)}>
        <SearchList<CompanyDeviceListItem>
          sections={filteredSections}
          selectedId={selectedItemId}
          onSelect={setSelectedItemId}
          loading={loading}
          error={error}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('security.companyDevices.searchPlaceholder')}
          filters={filters}
          activeFilter={activeFilter}
          onFilterChange={setActiveFilter}
          pageTitle={pageTitle}
          pageDescription={pageDescription}
          titleAction={<BriefcaseBusiness className="h-4 w-4 text-slate-300" />}
          emptyStateTitle={t('security.companyDevices.emptyStateTitle')}
          emptyStateDescription={
            availableScopes.length > 0
              ? t('security.companyDevices.emptyStateDescriptionManaged', {
                  count: availableScopes.length,
                  scopeCount: availableScopes.length,
                })
              : t('security.companyDevices.emptyStateDescriptionNoScopes')
          }
          noResultsTitle={t('security.companyDevices.noResultsTitle')}
          noResultsDescription={t('security.companyDevices.noResultsDescription')}
          headerActions={
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => void handleRefresh()}
                disabled={refreshing}
                className="inline-flex items-center gap-2 rounded-full border border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className="h-4 w-4" />
                <span>
                  {refreshing
                    ? t('security.companyDevices.refreshing')
                    : t('security.companyDevices.refresh')}
                </span>
              </button>
              {canManageAnyScope ? (
                <button
                  type="button"
                  onClick={() => {
                    setRegisterError(null);
                    if (selectedItem) {
                      setRegisterScopeKey(buildScopeKey(selectedItem.scope));
                    }
                    setRegisterDialogOpen(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30 focus:outline-none focus:ring-2 focus:ring-sky-400/50"
                >
                  <Plus className="h-4 w-4" />
                  <span>{t('security.companyDevices.registerOverride')}</span>
                </button>
              ) : null}
              {mode === 'admin-console' ? (
                <button
                  type="button"
                  onClick={() => void handleOpenPublishWorkspaceDialog()}
                  disabled={publishWorkspaceBusy}
                  className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30 focus:outline-none focus:ring-2 focus:ring-sky-400/50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Plus className="h-4 w-4" />
                  <span>{t('security.companyDevices.workspacePublishAction')}</span>
                </button>
              ) : null}
              {mode === 'admin-console' ? (
                <button
                  type="button"
                  onClick={() => {
                    setWorkspaceUrlError(null);
                    setWorkspaceUrlResult(null);
                    setWorkspaceUrlDialogOpen(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30 focus:outline-none focus:ring-2 focus:ring-sky-400/50"
                >
                  <Plus className="h-4 w-4" />
                  <span>{t('security.companyDevices.workspaceUrlAction')}</span>
                </button>
              ) : null}
            </div>
          }
        />

        <DetailView<CompanyDeviceListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={detailActions}
          title={selectedItem?.name ?? t('security.companyDevices.sharedDeviceFallback')}
          titleIcon={<Laptop className="h-5 w-5 text-slate-300" />}
          subtitle={
            selectedItem
              ? buildDeviceDescription(
                  selectedItem.device,
                  t('security.companyDevices.sharedDeviceDescription')
                )
              : undefined
          }
          emptyStateTitle={t('security.companyDevices.selectDeviceTitle')}
          emptyStateDescription={t('security.companyDevices.selectDeviceDescription')}
          onBack={() => setSelectedItemId(null)}
        />
      </SearchListLayout>

      {registerDialogOpen && canManageAnyScope && (
        <Dialog
          isOpen={registerDialogOpen}
          onClose={() => setRegisterDialogOpen(false)}
          maxWidth="2xl"
        >
          <div className="space-y-6 p-6 text-sm text-slate-200">
            <div>
              <h2 className="text-xl font-semibold text-white">
                {t('security.companyDevices.registerDialogTitle')}
              </h2>
              <p className="mt-1 text-slate-400">
                {t('security.companyDevices.registerDialogDescription')}
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-2 sm:col-span-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  {t('security.companyDevices.scope')}
                </span>
                <select
                  value={selectedRegisterScope ? buildScopeKey(selectedRegisterScope) : ''}
                  onChange={event => setRegisterScopeKey(event.target.value)}
                  className={inputClassName}
                >
                  {availableScopes.map(scope => (
                    <option key={buildScopeKey(scope)} value={buildScopeKey(scope)}>
                      {buildScopeLabel(scope, t)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="rounded-2xl border border-slate-800/60 bg-slate-950/60 p-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <InfoRow
                  label={t('security.companyDevices.scope')}
                  value={selectedRegisterScope ? buildScopeSummary(selectedRegisterScope, t) : '—'}
                />
                <InfoRow
                  label={t('security.companyDevices.company')}
                  value={selectedRegisterScope?.companyId || '—'}
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  {t('security.companyDevices.deviceHash')}
                </span>
                <input
                  type="text"
                  value={deviceIdDraft}
                  onChange={event => setDeviceIdDraft(event.target.value)}
                  placeholder={t('security.companyDevices.deviceIdPlaceholder')}
                  className={inputClassName}
                />
              </label>

              <label className="space-y-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  {t('security.companyDevices.deviceName')}
                </span>
                <input
                  type="text"
                  value={deviceNameDraft}
                  onChange={event => setDeviceNameDraft(event.target.value)}
                  placeholder={t('security.companyDevices.deviceNamePlaceholder')}
                  className={inputClassName}
                />
              </label>

              <label className="space-y-2 sm:col-span-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  {t('security.companyDevices.tunnelUrl')}
                </span>
                <input
                  type="text"
                  value={tunnelUrlDraft}
                  onChange={event => setTunnelUrlDraft(event.target.value)}
                  placeholder={t('security.companyDevices.tunnelUrlPlaceholder')}
                  className={inputClassName}
                />
              </label>

              {isAglitEmployee ? (
                <label className="space-y-2 sm:col-span-2">
                  <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                    {t('security.companyDevices.ownerEmail')}
                  </span>
                  <input
                    type="text"
                    value={ownerEmailDraft}
                    onChange={event => setOwnerEmailDraft(event.target.value)}
                    placeholder={t('security.companyDevices.ownerEmailPlaceholder')}
                    className={inputClassName}
                  />
                </label>
              ) : null}
            </div>

            {registerError ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-rose-100">
                {registerError}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setRegisterDialogOpen(false)}
                className="rounded-full border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
              >
                {t('common.action.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleRegisterDevice()}
                disabled={registerBusy || !selectedRegisterScope}
                className="inline-flex items-center gap-2 rounded-full border border-sky-400/40 px-4 py-2 text-sm font-medium text-sky-100 transition hover:border-sky-300 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Lock className="h-4 w-4" />
                <span>
                  {registerBusy
                    ? t('security.companyDevices.registeringDevice')
                    : t('security.companyDevices.registerDevice')}
                </span>
              </button>
            </div>
          </div>
        </Dialog>
      )}

      {workspaceUrlDialogOpen && mode === 'admin-console' ? (
        <Dialog
          isOpen={workspaceUrlDialogOpen}
          onClose={() => {
            if (!workspaceUrlRegisterBusy && !workspaceUrlDeleteBusy) {
              setWorkspaceUrlDialogOpen(false);
            }
          }}
          maxWidth="xl"
        >
          <div className="space-y-6 p-6 text-sm text-slate-200">
            <div>
              <h2 className="text-xl font-semibold text-white">
                {t('security.companyDevices.workspaceUrlDialogTitle')}
              </h2>
              <p className="mt-1 text-slate-400">
                {t('security.companyDevices.workspaceUrlDialogDescription')}
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-2 sm:col-span-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  {t('security.companyDevices.workspaceUrlWorkspaceId')}
                </span>
                <input
                  type="text"
                  value={workspaceIdDraft}
                  onChange={event => setWorkspaceIdDraft(event.target.value)}
                  placeholder={t('security.companyDevices.workspaceUrlWorkspaceIdPlaceholder')}
                  className={inputClassName}
                />
              </label>

              <label className="space-y-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  Device ID
                </span>
                <input
                  type="text"
                  value={workspaceDeviceIdDraft}
                  onChange={event => setWorkspaceDeviceIdDraft(event.target.value)}
                  placeholder="Enter the registered device ID"
                  className={inputClassName}
                />
              </label>

              <label className="space-y-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  {t('security.companyDevices.workspaceUrlSubdomain')}
                </span>
                <input
                  type="text"
                  value={workspaceSubdomainDraft}
                  onChange={event => setWorkspaceSubdomainDraft(event.target.value)}
                  placeholder={t('security.companyDevices.workspaceUrlSubdomainPlaceholder')}
                  className={inputClassName}
                />
              </label>
            </div>

            <div className="rounded-2xl border border-slate-800/60 bg-slate-950/60 p-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <InfoRow
                  label={t('security.companyDevices.workspaceUrlPreview')}
                  value={
                    workspaceSubdomainDraft.trim()
                      ? `https://${workspaceSubdomainDraft.trim().toLowerCase()}.aglit.ai`
                      : '—'
                  }
                />
                <InfoRow
                  label={t('security.companyDevices.workspaceUrlRegistered')}
                  value={workspaceUrlResult || '—'}
                />
              </div>
            </div>

            {workspaceUrlError ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-rose-100">
                {workspaceUrlError}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setWorkspaceUrlDialogOpen(false)}
                className="rounded-full border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
              >
                {t('common.action.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteWorkspaceUrl()}
                disabled={workspaceUrlRegisterBusy || workspaceUrlDeleteBusy}
                className="rounded-full border border-rose-400/40 px-4 py-2 text-sm font-medium text-rose-100 transition hover:border-rose-300 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                {workspaceUrlDeleteBusy
                  ? t('security.companyDevices.workspaceUrlDeleting')
                  : t('security.companyDevices.workspaceUrlDelete')}
              </button>
              <button
                type="button"
                onClick={() => void handleRegisterWorkspaceUrl()}
                disabled={workspaceUrlRegisterBusy || workspaceUrlDeleteBusy}
                className="inline-flex items-center gap-2 rounded-full border border-amber-400/40 px-4 py-2 text-sm font-medium text-amber-100 transition hover:border-amber-300 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Lock className="h-4 w-4" />
                <span>
                  {workspaceUrlRegisterBusy
                    ? t('security.companyDevices.workspaceUrlRegistering')
                    : t('security.companyDevices.workspaceUrlRegister')}
                </span>
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}

      {publishWorkspaceDialogOpen && mode === 'admin-console' ? (
        <Dialog
          isOpen={publishWorkspaceDialogOpen}
          onClose={() => {
            if (!publishWorkspaceBusy) {
              setPublishWorkspaceDialogOpen(false);
            }
          }}
          maxWidth="xl"
        >
          <div className="space-y-6 p-6 text-sm text-slate-200">
            <div>
              <h2 className="text-xl font-semibold text-white">
                {t('security.companyDevices.workspacePublishDialogTitle')}
              </h2>
              <p className="mt-1 text-slate-400">
                {t('security.companyDevices.workspacePublishDialogDescription')}
              </p>
            </div>

            <label className="space-y-2">
              <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                {t('security.companyDevices.workspacePublishReference')}
              </span>
              <select
                value={publishWorkspaceId}
                onChange={event => setPublishWorkspaceId(event.target.value)}
                className={inputClassName}
              >
                <option value="">{t('security.companyDevices.workspacePublishSelect')}</option>
                {availableWorkspaceReferences.map(reference => {
                  const label = reference.displayName || reference.slug || reference.id;
                  const suffix = reference.companyId ? ` · ${reference.companyId}` : '';
                  return (
                    <option key={reference.id} value={reference.id}>
                      {`${label}${suffix}`}
                    </option>
                  );
                })}
              </select>
            </label>

            {publishWorkspaceResult ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-emerald-100">
                {publishWorkspaceResult}
              </div>
            ) : null}

            {publishWorkspaceError ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-rose-100">
                {publishWorkspaceError}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setPublishWorkspaceDialogOpen(false)}
                className="rounded-full border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
              >
                {t('common.action.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handlePublishWorkspaceReference()}
                disabled={publishWorkspaceBusy}
                className="inline-flex items-center gap-2 rounded-full border border-sky-400/40 px-4 py-2 text-sm font-medium text-sky-100 transition hover:border-sky-300 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Lock className="h-4 w-4" />
                <span>
                  {publishWorkspaceBusy
                    ? t('security.companyDevices.workspacePublishing')
                    : t('security.companyDevices.workspacePublish')}
                </span>
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

export function CompanyDevicesPage({
  canAccessCompanyDevicesPage = false,
}: {
  canAccessCompanyDevicesPage?: boolean;
}) {
  return (
    <CompanyDevicesPageContent
      mode="company"
      canAccessCompanyDevicesPage={canAccessCompanyDevicesPage}
    />
  );
}

export function AdminConsolePage() {
  return <CompanyDevicesPageContent mode="admin-console" />;
}
