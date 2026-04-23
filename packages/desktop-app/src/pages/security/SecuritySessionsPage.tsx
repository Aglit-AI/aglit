import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  RemoteClientSession,
  RemoteSessionLocation,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
} from '@aglit-ai/types';
import {
  Building,
  Building2,
  Key,
  Laptop,
  Lock,
  MapPin,
  Plus,
  ShieldCheck,
  ShieldX,
  Smartphone,
  Sparkles,
  Tablet,
  Users,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import { DocsButton } from '../../components/DocsButton';
import { makeScopeBadge } from '../../components/ScopeBadge';
import { DocsExamples } from '../../components/docs/DocsExamples';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  SearchList,
  SearchListLayout,
} from '../../components/layouts';
import { getApiBaseUrl } from '../../config/api';
import { useAuth } from '../../hooks/useAuth';
import { isInternalAdminEmail } from '../../utils/internalAdmin';

interface SessionListItem extends BaseListItem {
  kind: 'session';
  session: RemoteClientSession;
}

type RemoteDeviceScopeType = 'company' | 'organization' | 'team';

type CompanyMembershipRow = {
  id: string;
  scopeType: 'company' | 'organization' | 'team';
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
  role: 'company_admin' | 'organization_admin' | 'team_admin' | 'member';
  roleLabel?: string;
  updatedAt: string;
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

interface DeviceRegistrationListItem extends BaseListItem {
  kind: 'device';
  registration: RemoteDeviceRegistrationRecord;
}

type SecurityListItem = SessionListItem | DeviceRegistrationListItem;

type RemoteDevicesResponse = {
  success?: boolean;
  error?: string;
  devices?: Array<{
    deviceId: string;
    deviceName: string;
    enabled?: boolean;
    shared?: boolean;
    registeredAt?: string;
    lastUpdated?: string;
    lastSeen?: string;
  }>;
  registrations?: RemoteDeviceRegistrationRecord[];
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

type RemoteUserAccessStatusResponse = {
  success?: boolean;
  status?: {
    enabled?: boolean;
    tunnelUrl?: string | null;
    deviceId?: string;
    deviceName?: string;
  };
  error?: string;
};

interface SessionOverviewTabProps {
  item: SessionListItem;
  formatDateTime: (value: string | null) => string;
  twoFactorRequired: boolean;
  challenges: RemoteTwoFactorChallenge[];
  onCancelChallenge: (challengeId: string) => void;
  cancellingChallengeId: string | null;
}

const formatDateTime = (value: string | null): string => {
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

const InfoRow = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div>
    <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">{label}</p>
    <p className="mt-1 text-sm font-medium text-slate-100">{value}</p>
  </div>
);

const regionDisplayNames =
  typeof Intl.DisplayNames !== 'undefined'
    ? new Intl.DisplayNames(undefined, { type: 'region' })
    : null;

const formatCountryName = (countryCode?: string | null): string | null => {
  if (!countryCode) {
    return null;
  }
  const normalized = countryCode.trim().toUpperCase();
  if (!normalized) {
    return null;
  }
  try {
    return regionDisplayNames?.of(normalized) ?? normalized;
  } catch {
    return normalized;
  }
};

const formatLocationLabel = (location: RemoteSessionLocation): string => {
  const parts = [location.city, location.region, formatCountryName(location.country)]
    .filter(part => typeof part === 'string' && part.trim().length > 0)
    .map(part => part!.trim());
  if (parts.length > 0) {
    return parts.join(', ');
  }
  return formatCountryName(location.country) ?? '';
};

const hasLocationCoordinates = (location?: RemoteSessionLocation | null): boolean => {
  return typeof location?.latitude === 'number' && typeof location?.longitude === 'number';
};

const buildLocationDetails = (session: RemoteClientSession, t: TypedTFunction) => {
  const details: { label: string; value: string }[] = [];
  if (session.ipAddress && session.ipAddress.trim().length > 0) {
    details.push({ label: t('security.sessions.lastKnownIp'), value: session.ipAddress.trim() });
  }
  if (session.location?.timezone) {
    details.push({ label: t('security.sessions.timezone'), value: session.location.timezone });
  }
  if (typeof session.location?.accuracyRadiusKm === 'number') {
    details.push({
      label: t('security.sessions.accuracyRadius'),
      value: t('security.sessions.accuracyRadiusValue', { km: session.location.accuracyRadiusKm }),
    });
  }
  if (hasLocationCoordinates(session.location)) {
    details.push({
      label: t('security.sessions.coordinates'),
      value: `${session.location!.latitude!.toFixed(2)}, ${session.location!.longitude!.toFixed(2)}`,
    });
  }
  return details;
};

const resolveDeviceIcon = (session: RemoteClientSession, className = 'h-5 w-5') => {
  const ua = `${session.userAgent ?? ''} ${session.userAgentSummary ?? ''}`.toLowerCase();
  if (ua.includes('ipad') || ua.includes('tablet')) {
    return <Tablet className={className} />;
  }
  if (ua.includes('iphone') || ua.includes('android') || ua.includes('mobile')) {
    return <Smartphone className={className} />;
  }
  return <Laptop className={className} />;
};

const SessionOverviewTab: React.FC<SessionOverviewTabProps> = ({
  item,
  formatDateTime,
  twoFactorRequired,
  challenges,
  onCancelChallenge,
  cancellingChallengeId,
}) => {
  const { t } = useTypedTranslation();
  const session = item.session;
  const locationLabel = session.location
    ? formatLocationLabel(session.location) || t('security.sessions.unknownLocation')
    : t('security.sessions.unknownLocation');
  const deviceChallenges = challenges.filter(
    challenge => challenge.deviceFingerprint === session.deviceFingerprint
  );
  const locationDetails = buildLocationDetails(session, t);

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title={t('security.sessions.deviceLocation')}
        description={t('security.sessions.deviceLocationDescription')}
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-lg font-semibold text-blue-100">
            <MapPin className="h-5 w-5 text-blue-300" />
            <span>{locationLabel}</span>
          </div>
          <div className="rounded-2xl border border-slate-800/60 bg-slate-950/60 p-4 text-sm text-slate-300">
            <p>
              {session.ipAddress
                ? t('security.sessions.lastIp', { ip: session.ipAddress })
                : t('security.sessions.ipUnavailable')}
              {session.lastAccessedAt || session.createdAt ? (
                <>
                  {' '}
                  ·{' '}
                  {t('security.sessions.lastActiveTime', {
                    time: formatDateTime(session.lastAccessedAt ?? session.createdAt),
                  })}
                </>
              ) : null}
            </p>
            {locationDetails.length > 0 ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {locationDetails.map(detail => (
                  <InfoRow key={detail.label} label={detail.label} value={detail.value} />
                ))}
              </div>
            ) : null}
          </div>
          <p className="text-[11px] text-slate-500">
            {session.location?.resolvedAt
              ? t('security.sessions.locationUpdated', {
                  time: formatDateTime(session.location.resolvedAt),
                })
              : t('security.sessions.locationUpdatesOnReconnect')}
          </p>
        </div>
      </DetailSectionCard>

      {deviceChallenges.length > 0 && (
        <DetailSectionCard
          title={t('security.twoFactor.pendingVerificationCodes')}
          description={t('security.twoFactor.pendingVerificationDescription')}
        >
          <ul className="space-y-3">
            {deviceChallenges.map(challenge => (
              <li
                key={challenge.challengeId}
                className="flex items-start justify-between rounded-xl border border-blue-500/20 bg-blue-500/5 px-4 py-3"
              >
                <div>
                  <p className="text-sm font-medium text-blue-100">
                    {t('security.twoFactor.requested', {
                      time: formatDateTime(challenge.createdAt),
                    })}
                  </p>
                  <p className="text-xs text-blue-200/70">
                    {t('security.twoFactor.expires', { time: formatDateTime(challenge.expiresAt) })}
                  </p>
                  {challenge.userAgentSummary ? (
                    <p className="text-[11px] text-blue-200/60">
                      {t('security.twoFactor.client', { client: challenge.userAgentSummary })}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => onCancelChallenge(challenge.challengeId)}
                  disabled={cancellingChallengeId === challenge.challengeId}
                  className="rounded-full border border-blue-400/40 px-3 py-1.5 text-xs font-medium text-blue-100 transition hover:border-blue-300 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {cancellingChallengeId === challenge.challengeId
                    ? t('common.status.cancelling')
                    : t('common.action.cancel')}
                </button>
              </li>
            ))}
          </ul>
        </DetailSectionCard>
      )}

      <DetailSectionCard
        title={t('security.sessions.requestSigning')}
        description={t('security.sessions.requestSigningDescription')}
      >
        <div className="space-y-3">
          {session.signingPublicKey ? (
            <>
              <div className="flex items-center gap-2 text-sm font-medium text-emerald-400">
                <ShieldCheck className="h-4 w-4" />
                <span>{t('security.sessions.requestSigningEnabled')}</span>
              </div>
              <div className="rounded-xl border border-slate-800/60 bg-slate-950/60 p-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <InfoRow
                    label={t('security.sessions.algorithm')}
                    value={session.signingKeyAlgorithm ?? 'Ed25519'}
                  />
                  <InfoRow
                    label={t('security.sessions.publicKey')}
                    value={
                      <span className="font-mono text-xs break-all">
                        {session.signingPublicKey.substring(0, 16)}…
                        {session.signingPublicKey.substring(session.signingPublicKey.length - 8)}
                      </span>
                    }
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                {t('security.sessions.signingEnabledDescription')}
              </p>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 text-sm font-medium text-amber-400">
                <Key className="h-4 w-4" />
                <span>{t('security.sessions.requestSigningNotConfigured')}</span>
              </div>
              <p className="text-xs text-slate-500">
                {t('security.sessions.signingNotConfiguredDescription')}
              </p>
            </>
          )}
        </div>
      </DetailSectionCard>

      {!twoFactorRequired ? (
        <DetailSectionCard title={t('security.twoFactor.status')}>
          <p className="text-xs text-slate-500">{t('security.twoFactor.disabledDescription')}</p>
        </DetailSectionCard>
      ) : null}
    </div>
  );
};

const DeviceRegistrationOverviewTab: React.FC<{
  item: DeviceRegistrationListItem;
  formatDateTime: (value: string | null) => string;
}> = ({ item, formatDateTime }) => {
  const registration = item.registration;
  const scopeLabel = formatRegistrationScopeLabel(registration);

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title="Shared scope"
        description="Where this device is shared for remote access."
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-lg font-semibold text-blue-100">
            {resolveDeviceRegistrationIcon(registration, 'h-5 w-5 text-blue-300')}
            <span>{scopeLabel}</span>
          </div>
          <div className="rounded-2xl border border-slate-800/60 bg-slate-950/60 p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <InfoRow
                label="Share type"
                value={registration.registrationType === 'personal' ? 'Personal' : 'Scoped share'}
              />
              <InfoRow label="Status" value={registration.enabled ? 'Enabled' : 'Disabled'} />
              {registration.scopeType ? (
                <InfoRow label="Scope type" value={registration.scopeType} />
              ) : null}
              {registration.scopeId ? (
                <InfoRow label="Scope ID" value={registration.scopeId} />
              ) : null}
              {registration.companyId ? (
                <InfoRow label="Company" value={registration.companyId} />
              ) : null}
              {registration.organizationId ? (
                <InfoRow label="Organization" value={registration.organizationId} />
              ) : null}
              {registration.teamId ? <InfoRow label="Team" value={registration.teamId} /> : null}
              {registration.ownerEmail ? (
                <InfoRow label="Owner" value={registration.ownerEmail} />
              ) : null}
            </div>
          </div>
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title="Timeline"
        description="When this device registration was created and last used."
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <InfoRow label="Registered" value={formatDateTime(registration.registeredAt || null)} />
          <InfoRow label="Updated" value={formatDateTime(registration.lastUpdated || null)} />
          <InfoRow label="Last seen" value={formatDateTime(registration.lastSeen || null)} />
        </div>
      </DetailSectionCard>
    </div>
  );
};

const buildSessionItems = (sessions: RemoteClientSession[], t: TypedTFunction): SessionListItem[] =>
  sessions.map(session => ({
    id: `session:${session.sessionId}`,
    name: session.deviceLabel || t('security.sessions.unnamedDevice'),
    description:
      session.userAgentSummary ||
      (session.userAgent && session.userAgent.trim().length > 0
        ? session.userAgent
        : session.userEmail) ||
      t('security.sessions.remoteSession'),
    createdAt: session.createdAt,
    lastUsed: session.lastAccessedAt ?? session.createdAt,
    isActive: session.status === 'active',
    kind: 'session',
    session,
  }));

const formatRegistrationScopeLabel = (registration: RemoteDeviceRegistrationRecord): string => {
  if (registration.registrationType === 'personal') {
    return 'Personal device registration';
  }

  if (registration.scopeType === 'team') {
    return registration.teamId || registration.scopeId || 'Team scope';
  }
  if (registration.scopeType === 'organization') {
    return registration.organizationId || registration.scopeId || 'Organization scope';
  }
  return registration.companyId || registration.scopeId || 'Company scope';
};

const buildDeviceRegistrationDescription = (
  registration: RemoteDeviceRegistrationRecord
): string => {
  const statusLabel = registration.enabled ? 'Enabled' : 'Disabled';
  if (registration.registrationType === 'personal') {
    return `Personal device registration · ${statusLabel}`;
  }
  const scopeTypeLabel =
    registration.scopeType === 'team'
      ? 'Team'
      : registration.scopeType === 'organization'
        ? 'Organization'
        : 'Company';
  return `${scopeTypeLabel} scope · ${formatRegistrationScopeLabel(registration)} · ${statusLabel}`;
};

const buildDeviceRegistrationTags = (
  registration: RemoteDeviceRegistrationRecord
): BaseListItem['tags'] => {
  if (registration.registrationType === 'personal') {
    return [];
  }

  if (registration.scopeType === 'team') {
    return [
      {
        id: 'scope-team',
        name: makeScopeBadge('team', registration.teamId || registration.scopeId || 'Team'),
      },
    ];
  }
  if (registration.scopeType === 'organization') {
    return [
      {
        id: 'scope-org',
        name: makeScopeBadge('org', registration.organizationId || registration.scopeId || 'Org'),
      },
    ];
  }
  return [
    {
      id: 'scope-company',
      name: makeScopeBadge('company', registration.companyId || registration.scopeId || 'Company'),
    },
  ];
};

const resolveDeviceRegistrationIcon = (
  registration: RemoteDeviceRegistrationRecord,
  className = 'h-5 w-5'
) => {
  if (registration.registrationType === 'personal') {
    return <Laptop className={className} />;
  }
  if (registration.scopeType === 'team') {
    return <Users className={className} />;
  }
  if (registration.scopeType === 'organization') {
    return <Building className={className} />;
  }
  return <Building2 className={className} />;
};

const buildDeviceRegistrationItems = (
  registrations: RemoteDeviceRegistrationRecord[]
): DeviceRegistrationListItem[] =>
  registrations.map(registration => ({
    id: `device:${registration.registrationType}:${registration.scopeType || 'personal'}:${registration.scopeId || registration.deviceId}:${registration.deviceId}`,
    name: registration.deviceName,
    description: buildDeviceRegistrationDescription(registration),
    createdAt: registration.registeredAt || registration.lastUpdated || registration.lastSeen || '',
    lastUsed: registration.lastSeen || registration.lastUpdated || registration.registeredAt,
    isActive: registration.enabled,
    icon: resolveDeviceRegistrationIcon(registration, 'h-5 w-5 text-slate-300'),
    tags: buildDeviceRegistrationTags(registration),
    kind: 'device',
    registration,
  }));

export function SecuritySessionsPage() {
  const { t } = useTypedTranslation();
  const { user } = useAuth();
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [deviceRegistrations, setDeviceRegistrations] = useState<DeviceRegistrationListItem[]>([]);
  const [companyRoles, setCompanyRoles] = useState<CompanyMembershipRow[]>([]);
  const [remoteUserAccessStatus, setRemoteUserAccessStatus] = useState<{
    enabled: boolean;
    tunnelUrl: string | null;
    deviceId: string;
    deviceName: string;
  } | null>(null);
  const [pendingChallenges, setPendingChallenges] = useState<RemoteTwoFactorChallenge[]>([]);
  const [twoFactorRequired, setTwoFactorRequired] = useState(true);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const [revokingDeviceShareId, setRevokingDeviceShareId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);
  const [cancellingChallengeId, setCancellingChallengeId] = useState<string | null>(null);
  const [showSessionDocs, setShowSessionDocs] = useState(false);
  const [docsTab, setDocsTab] = useState<'overview' | 'apis'>('overview');
  const [showRegisterDeviceDialog, setShowRegisterDeviceDialog] = useState(false);
  const [registerDeviceError, setRegisterDeviceError] = useState<string | null>(null);
  const [registerDeviceBusy, setRegisterDeviceBusy] = useState(false);
  const [deviceNameDraft, setDeviceNameDraft] = useState('');
  const [deviceNameSaving, setDeviceNameSaving] = useState(false);
  const [scopeType, setScopeType] = useState<RemoteDeviceScopeType>('company');
  const [scopeCompanyId, setScopeCompanyId] = useState('');
  const [scopeOrganizationId, setScopeOrganizationId] = useState('');
  const [scopeTeamId, setScopeTeamId] = useState('');
  const [companyOverview, setCompanyOverview] = useState<CompanyOverviewResponse | null>(null);
  const [companyOverviewLoading, setCompanyOverviewLoading] = useState(false);
  const streamRef = useRef<EventSource | null>(null);

  const serverPortHint = useMemo(() => {
    if (typeof window !== 'undefined' && typeof (window as any) === 'object') {
      const fromWindow = (window as any).AGLIT_SERVER_PORT;
      if (typeof fromWindow === 'string' && fromWindow.trim().length > 0) {
        return fromWindow.trim();
      }
      if (typeof fromWindow === 'number') {
        return String(fromWindow);
      }
    }
    if (typeof process !== 'undefined' && process?.env) {
      const envPort =
        (typeof process.env.SERVER_PORT === 'string' && process.env.SERVER_PORT.trim()) ||
        (typeof process.env.PORT === 'string' && process.env.PORT.trim());
      if (envPort) {
        return envPort;
      }
    }
    return '49117';
  }, []);

  const sessionsApiBaseUrl = useMemo(() => `http://localhost:${serverPortHint}`, [serverPortHint]);

  const securityOperationIds = useMemo(
    () => ({
      list: ['getRemoteSessions'],
      stream: ['streamRemoteSessions'],
      revoke: ['revokeRemoteSession'],
      cancel: ['cancelRemoteChallenge'],
    }),
    []
  );

  const applySummary = useCallback(
    (summary: RemoteSessionSummary) => {
      const items = buildSessionItems(summary.sessions ?? [], t);
      setSessions(items);
      setPendingChallenges(summary.challenges ?? []);
      // Only clear selection if currently selected session no longer exists
      setSelectedItemId(prev => {
        if (prev && !prev.startsWith('session:')) {
          return prev;
        }
        if (prev && items.some(item => item.id === prev)) {
          return prev;
        }
        return null;
      });
    },
    [t]
  );
  const handleOpenSessionDocs = useCallback(() => {
    setDocsTab('overview');
    setShowSessionDocs(true);
  }, []);
  const handleCloseSessionDocs = useCallback(() => {
    setShowSessionDocs(false);
  }, []);

  const normalizedUserEmail =
    typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  const isAglitEmployee = isInternalAdminEmail(normalizedUserEmail);

  const refreshRemoteDeviceRegistrations = useCallback(async () => {
    const response = await typedApi.call<RemoteDevicesResponse>({
      method: 'GET',
      path: '/oauth/remote-devices',
    });

    if (!response?.success) {
      const errorMessage =
        response && typeof response === 'object' && 'error' in response
          ? (response.error as string | undefined)
          : undefined;
      throw new Error(errorMessage || 'Failed to load registered devices');
    }

    const registrations = Array.isArray(response.registrations) ? response.registrations : [];
    setDeviceRegistrations(buildDeviceRegistrationItems(registrations));
  }, []);

  const refreshCompanyRoles = useCallback(async () => {
    const response = await typedApi.call<CompanyRolesResponse>({
      method: 'GET',
      path: '/oauth/company/roles',
    });

    if (!response?.success) {
      throw new Error(response?.error || 'Failed to load company roles');
    }

    setCompanyRoles(Array.isArray(response.roles) ? response.roles : []);
  }, []);

  const refreshRemoteUserAccessStatus = useCallback(async () => {
    const response = await typedApi.call<RemoteUserAccessStatusResponse>({
      method: 'GET',
      path: '/system/remote-user-access',
    });

    if (!response?.success || !response.status) {
      throw new Error(response?.error || 'Failed to load local device status');
    }

    setRemoteUserAccessStatus({
      enabled: response.status.enabled !== false,
      tunnelUrl: response.status.tunnelUrl ?? null,
      deviceId: response.status.deviceId || '',
      deviceName: response.status.deviceName || 'This device',
    });
  }, []);

  const refreshRegistrationContext = useCallback(async () => {
    try {
      await Promise.all([
        refreshRemoteDeviceRegistrations(),
        refreshCompanyRoles(),
        refreshRemoteUserAccessStatus(),
      ]);
    } catch (err) {
      console.error('❌ Failed to load remote device registrations:', err);
    }
  }, [refreshCompanyRoles, refreshRemoteDeviceRegistrations, refreshRemoteUserAccessStatus]);

  const refreshSessions = useCallback(async () => {
    setLoading(true);
    try {
      const response = await typedApi.get('/system/security/remote-sessions');

      if (!response?.success || !response.summary) {
        setError(t('security.sessions.errorLoadingSessions'));
        return;
      }

      // API returns OpenAPI types; cast for legacy type compatibility
      applySummary(response.summary as unknown as RemoteSessionSummary);
      setTwoFactorRequired(response.twoFactorRequired !== false);
      setError(null);
    } catch (err) {
      console.error('❌ Failed to load remote sessions:', err);
      setError(err instanceof Error ? err.message : t('security.sessions.errorLoadingSessions'));
    } finally {
      setLoading(false);
    }
  }, [applySummary, t]);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  useEffect(() => {
    void refreshRegistrationContext();
  }, [refreshRegistrationContext]);

  useEffect(() => {
    if (!showRegisterDeviceDialog) {
      return;
    }
    setDeviceNameDraft(remoteUserAccessStatus?.deviceName || '');
  }, [remoteUserAccessStatus?.deviceName, showRegisterDeviceDialog]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    let closed = false;
    let retryTimer: number | undefined;

    const establishStream = () => {
      if (closed) {
        return;
      }

      try {
        const source = new EventSource(
          `${getApiBaseUrl()}/system/security/remote-sessions/stream`,
          { withCredentials: true }
        );

        streamRef.current = source;

        source.onmessage = event => {
          try {
            const payload = JSON.parse(event.data) as {
              summary: RemoteSessionSummary;
              twoFactorRequired?: boolean;
            };
            applySummary(payload.summary);
            setTwoFactorRequired(payload.twoFactorRequired !== false);
            setLoading(false);
            setError(null);
          } catch (parseError) {
            console.error('Failed to parse remote session stream payload:', parseError);
          }
        };

        source.onerror = () => {
          source.close();
          streamRef.current = null;
          if (!closed) {
            if (retryTimer !== undefined) {
              window.clearTimeout(retryTimer);
            }
            retryTimer = window.setTimeout(establishStream, 5000);
          }
        };
      } catch (streamError) {
        console.error('Failed to open remote session stream:', streamError);
        if (!closed) {
          if (retryTimer !== undefined) {
            window.clearTimeout(retryTimer);
          }
          retryTimer = window.setTimeout(establishStream, 5000);
        }
      }
    };

    establishStream();

    return () => {
      closed = true;
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
      }
      if (streamRef.current) {
        streamRef.current.close();
        streamRef.current = null;
      }
    };
  }, [applySummary]);

  const manageableCompanyIds = useMemo(() => {
    const ids = new Set<string>();
    for (const role of companyRoles) {
      if (
        role.role === 'company_admin' ||
        role.role === 'organization_admin' ||
        role.role === 'team_admin'
      ) {
        ids.add(role.companyId);
      }
    }
    return Array.from(ids.values()).sort((left, right) => left.localeCompare(right));
  }, [companyRoles]);

  useEffect(() => {
    if (!scopeCompanyId && manageableCompanyIds.length > 0) {
      setScopeCompanyId(manageableCompanyIds[0]);
    }
  }, [manageableCompanyIds, scopeCompanyId]);

  useEffect(() => {
    if (!showRegisterDeviceDialog || isAglitEmployee || !scopeCompanyId) {
      return;
    }

    let cancelled = false;
    setCompanyOverviewLoading(true);
    setRegisterDeviceError(null);

    void typedApi
      .call<CompanyOverviewResponse>({
        method: 'GET',
        path: `/oauth/company/overview?companyId=${encodeURIComponent(scopeCompanyId)}&limit=25`,
      })
      .then(response => {
        if (cancelled) {
          return;
        }
        if (!response?.success) {
          throw new Error(response?.error || 'Failed to load company scopes');
        }
        setCompanyOverview(response);
      })
      .catch(err => {
        if (!cancelled) {
          console.error('❌ Failed to load company scope options:', err);
          setCompanyOverview(null);
          setRegisterDeviceError(
            err instanceof Error ? err.message : 'Failed to load company scope options'
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCompanyOverviewLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isAglitEmployee, scopeCompanyId, showRegisterDeviceDialog]);

  const selectedCompanyRoles = useMemo(
    () => companyRoles.filter(role => role.companyId === scopeCompanyId),
    [companyRoles, scopeCompanyId]
  );

  const canRegisterCompanyScope = useMemo(
    () => isAglitEmployee || selectedCompanyRoles.some(role => role.role === 'company_admin'),
    [isAglitEmployee, selectedCompanyRoles]
  );

  const allowedOrganizationIds = useMemo(() => {
    if (isAglitEmployee) {
      return [];
    }
    const organizations = companyOverview?.joinOptions?.organizations || [];
    const companyAdmin = selectedCompanyRoles.some(role => role.role === 'company_admin');
    if (companyAdmin) {
      return organizations.map(org => org.organizationId);
    }

    const ids = new Set<string>();
    for (const role of selectedCompanyRoles) {
      if (role.role !== 'organization_admin') {
        continue;
      }
      const organizationId =
        role.organizationId || (role.scopeType === 'organization' ? role.scopeId : '');
      if (organizationId) {
        ids.add(organizationId);
      }
    }
    return Array.from(ids.values()).sort((left, right) => left.localeCompare(right));
  }, [companyOverview?.joinOptions?.organizations, isAglitEmployee, selectedCompanyRoles]);

  const allowedTeamOptions = useMemo(() => {
    if (isAglitEmployee) {
      return [];
    }
    const teams = companyOverview?.joinOptions?.teams || [];
    const companyAdmin = selectedCompanyRoles.some(role => role.role === 'company_admin');
    if (companyAdmin) {
      return teams
        .filter(team => !scopeOrganizationId || team.organizationId === scopeOrganizationId)
        .map(team => ({ teamId: team.teamId, organizationId: team.organizationId }));
    }

    const orgAdminIds = new Set<string>();
    const directTeams = new Map<string, { teamId: string; organizationId?: string }>();
    for (const role of selectedCompanyRoles) {
      if (role.role === 'organization_admin') {
        const organizationId =
          role.organizationId || (role.scopeType === 'organization' ? role.scopeId : '');
        if (organizationId) {
          orgAdminIds.add(organizationId);
        }
      }
      if (role.role === 'team_admin') {
        const teamId = role.teamId || (role.scopeType === 'team' ? role.scopeId : '');
        if (teamId) {
          directTeams.set(teamId, { teamId, organizationId: role.organizationId });
        }
      }
    }

    for (const team of teams) {
      if (team.organizationId && orgAdminIds.has(team.organizationId)) {
        directTeams.set(team.teamId, { teamId: team.teamId, organizationId: team.organizationId });
      }
    }
    return Array.from(directTeams.values())
      .filter(team => !scopeOrganizationId || team.organizationId === scopeOrganizationId)
      .sort((left, right) => left.teamId.localeCompare(right.teamId));
  }, [
    companyOverview?.joinOptions?.teams,
    isAglitEmployee,
    scopeOrganizationId,
    selectedCompanyRoles,
  ]);

  const availableScopeTypes = useMemo(() => {
    if (isAglitEmployee) {
      return ['company', 'organization', 'team'] as RemoteDeviceScopeType[];
    }
    const result: RemoteDeviceScopeType[] = [];
    if (canRegisterCompanyScope) {
      result.push('company');
    }
    if (allowedOrganizationIds.length > 0) {
      result.push('organization');
    }
    if (allowedTeamOptions.length > 0) {
      result.push('team');
    }
    return result;
  }, [
    allowedOrganizationIds.length,
    allowedTeamOptions.length,
    canRegisterCompanyScope,
    isAglitEmployee,
  ]);

  useEffect(() => {
    if (availableScopeTypes.length === 0) {
      return;
    }
    if (!availableScopeTypes.includes(scopeType)) {
      setScopeType(availableScopeTypes[0]);
    }
  }, [availableScopeTypes, scopeType]);

  useEffect(() => {
    if (
      !isAglitEmployee &&
      scopeType === 'organization' &&
      !scopeOrganizationId &&
      allowedOrganizationIds.length > 0
    ) {
      setScopeOrganizationId(allowedOrganizationIds[0]);
    }
    if (!isAglitEmployee && scopeType === 'team' && !scopeTeamId && allowedTeamOptions.length > 0) {
      setScopeTeamId(allowedTeamOptions[0].teamId);
    }
  }, [
    allowedOrganizationIds,
    allowedTeamOptions,
    isAglitEmployee,
    scopeOrganizationId,
    scopeTeamId,
    scopeType,
  ]);

  const currentDeviceShares = useMemo(
    () =>
      remoteUserAccessStatus?.deviceId
        ? deviceRegistrations.filter(
            item =>
              item.registration.registrationType === 'scoped' &&
              item.registration.deviceId === remoteUserAccessStatus.deviceId
          )
        : [],
    [deviceRegistrations, remoteUserAccessStatus?.deviceId]
  );

  const allItems = useMemo<SecurityListItem[]>(
    () => [...sessions, ...currentDeviceShares],
    [currentDeviceShares, sessions]
  );

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return allItems.filter(item => {
      if (activeFilter === 'sessions' && item.kind !== 'session') {
        return false;
      }
      if (activeFilter === 'devices' && item.kind !== 'device') {
        return false;
      }
      if (!query) {
        return true;
      }
      const scopeText =
        item.kind === 'device'
          ? [
              item.registration.scopeType,
              item.registration.scopeId,
              item.registration.companyId,
              item.registration.organizationId,
              item.registration.teamId,
              item.registration.ownerEmail,
            ]
          : [];
      const sessionEmail = item.kind === 'session' ? item.session.userEmail : undefined;
      const haystack = [item.name, item.description, sessionEmail]
        .filter(Boolean)
        .concat(scopeText.filter(Boolean) as string[])
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [activeFilter, allItems, searchQuery]);

  const filteredSections = useMemo(() => {
    const sessionSectionItems = filteredItems.filter(
      (item): item is SessionListItem => item.kind === 'session'
    );
    const deviceSectionItems = filteredItems.filter(
      (item): item is DeviceRegistrationListItem => item.kind === 'device'
    );
    return [
      {
        id: 'sessions',
        label: 'Active sessions',
        items: sessionSectionItems,
      },
      {
        id: 'devices',
        label: 'Companies, orgs, or teams this device is shared with',
        items: deviceSectionItems,
      },
    ];
  }, [filteredItems]);

  // Clear selection if it no longer exists, but don't auto-select
  useEffect(() => {
    if (selectedItemId && !filteredItems.some(item => item.id === selectedItemId)) {
      setSelectedItemId(null);
    }
  }, [filteredItems, selectedItemId]);

  const selectedItem = useMemo(
    () => allItems.find(item => item.id === selectedItemId) ?? null,
    [allItems, selectedItemId]
  );

  const handleSelectItem = useCallback((id: string) => {
    setSelectedItemId(id);
  }, []);

  const handleRevokeSession = useCallback(
    async (sessionId: string) => {
      setRevokingSessionId(sessionId);
      try {
        const response = await typedApi.delete('/system/security/remote-sessions/{sessionId}', {
          params: { sessionId },
        });

        if (!response?.success || !response.summary) {
          throw new Error('Failed to revoke session');
        }

        applySummary(response.summary as unknown as RemoteSessionSummary);
      } catch (err) {
        console.error('❌ Failed to revoke remote session:', err);
        alert(err instanceof Error ? err.message : t('security.sessions.errorRevokingSession'));
      } finally {
        setRevokingSessionId(null);
      }
    },
    [applySummary, t]
  );

  const handleCancelChallenge = useCallback(
    async (challengeId: string) => {
      setCancellingChallengeId(challengeId);
      try {
        const response = await typedApi.delete('/system/security/remote-challenges/{challengeId}', {
          params: { challengeId },
        });

        if (!response?.success || !response.summary) {
          throw new Error('Failed to cancel challenge');
        }

        applySummary(response.summary as unknown as RemoteSessionSummary);
      } catch (err) {
        console.error('❌ Failed to cancel remote challenge:', err);
        alert(
          err instanceof Error ? err.message : t('security.twoFactor.errorCancellingChallenge')
        );
      } finally {
        setCancellingChallengeId(null);
      }
    },
    [applySummary, t]
  );

  const handleRevokeAllSessions = useCallback(async () => {
    setRevokingAll(true);
    try {
      const response = await typedApi.delete('/system/security/remote-sessions');

      if (!response?.success || !response.summary) {
        throw new Error('Failed to revoke sessions');
      }

      applySummary(response.summary as unknown as RemoteSessionSummary);
      setError(null);
    } catch (err) {
      console.error('❌ Failed to revoke all remote sessions:', err);
      alert(err instanceof Error ? err.message : t('security.sessions.errorRevokingAllSessions'));
    } finally {
      setRevokingAll(false);
    }
  }, [applySummary, t]);

  const handleRevokeScopedDevice = useCallback(
    async (registration: RemoteDeviceRegistrationRecord) => {
      if (
        registration.registrationType !== 'scoped' ||
        !registration.scopeType ||
        !registration.scopeId
      ) {
        return;
      }

      const confirmed =
        typeof window === 'undefined'
          ? true
          : window.confirm(
              `Revoke this device's shared access for ${formatRegistrationScopeLabel(registration)}?`
            );
      if (!confirmed) {
        return;
      }

      const itemId = `device:${registration.registrationType}:${registration.scopeType}:${registration.scopeId}:${registration.deviceId}`;
      setRevokingDeviceShareId(itemId);
      try {
        const revokePath = `/oauth/remote-devices/scoped?deviceId=${encodeURIComponent(
          registration.deviceId
        )}&scopeType=${encodeURIComponent(registration.scopeType)}&scopeId=${encodeURIComponent(
          registration.scopeId
        )}`;
        const response = await typedApi.call<{
          success?: boolean;
          error?: string;
          message?: string;
        }>({
          method: 'DELETE',
          path: revokePath,
        });

        if (!response?.success) {
          throw new Error(
            response?.error || response?.message || 'Failed to revoke shared device access'
          );
        }

        await refreshRemoteDeviceRegistrations();
      } catch (err) {
        console.error('❌ Failed to revoke scoped remote device:', err);
        alert(err instanceof Error ? err.message : 'Failed to revoke shared device access');
      } finally {
        setRevokingDeviceShareId(null);
      }
    },
    [refreshRemoteDeviceRegistrations]
  );

  const persistRemoteDeviceName = useCallback(
    async (nextDeviceNameRaw: string): Promise<string> => {
      const nextDeviceName = nextDeviceNameRaw.trim();
      if (!nextDeviceName) {
        throw new Error('Device name is required.');
      }

      const localStatus = remoteUserAccessStatus;
      setDeviceNameSaving(true);
      try {
        const settingsResponse = await typedApi.call<{ success?: boolean; error?: string }>({
          method: 'PUT',
          path: '/system/user-settings',
          body: {
            remoteAccessDeviceName: nextDeviceName,
          },
        });

        if (!settingsResponse?.success) {
          throw new Error(settingsResponse?.error || 'Failed to save device name');
        }

        if (localStatus?.deviceId && localStatus.tunnelUrl) {
          const syncResponse = await typedApi.call<{
            success?: boolean;
            error?: string;
            message?: string;
          }>({
            method: 'POST',
            path: '/oauth/remote-devices',
            body: {
              deviceId: localStatus.deviceId,
              deviceName: nextDeviceName,
              tunnelUrl: localStatus.tunnelUrl,
              enabled: true,
            },
          });

          if (!syncResponse?.success) {
            throw new Error(
              syncResponse?.error || syncResponse?.message || 'Failed to sync device name'
            );
          }
        }

        setRemoteUserAccessStatus(prev =>
          prev
            ? {
                ...prev,
                deviceName: nextDeviceName,
              }
            : prev
        );
        setDeviceNameDraft(nextDeviceName);
        await Promise.all([refreshRemoteUserAccessStatus(), refreshRemoteDeviceRegistrations()]);
        return nextDeviceName;
      } finally {
        setDeviceNameSaving(false);
      }
    },
    [refreshRemoteDeviceRegistrations, refreshRemoteUserAccessStatus, remoteUserAccessStatus]
  );

  const handleOpenRegisterDeviceDialog = useCallback(() => {
    setRegisterDeviceError(null);
    setDeviceNameDraft(remoteUserAccessStatus?.deviceName || '');
    setShowRegisterDeviceDialog(true);
  }, [remoteUserAccessStatus?.deviceName]);

  const handleCloseRegisterDeviceDialog = useCallback(() => {
    setShowRegisterDeviceDialog(false);
    setRegisterDeviceError(null);
  }, []);

  const handleSaveDeviceName = useCallback(async () => {
    setRegisterDeviceError(null);
    try {
      await persistRemoteDeviceName(deviceNameDraft);
    } catch (err) {
      setRegisterDeviceError(err instanceof Error ? err.message : 'Failed to save device name');
    }
  }, [deviceNameDraft, persistRemoteDeviceName]);

  const handleRegisterScopedDevice = useCallback(async () => {
    const localStatus = remoteUserAccessStatus;
    if (!localStatus?.deviceId || !localStatus.tunnelUrl) {
      setRegisterDeviceError(
        'Anywhere Access must be enabled on this device before it can be shared to a scope.'
      );
      return;
    }

    if (!isAglitEmployee && availableScopeTypes.length === 0) {
      setRegisterDeviceError(
        'You do not have admin access to any company, organization, or team scope.'
      );
      return;
    }

    const trimmedCompanyId = scopeCompanyId.trim().toLowerCase();
    const trimmedOrganizationId = scopeOrganizationId.trim();
    const trimmedTeamId = scopeTeamId.trim();
    const trimmedDeviceName = deviceNameDraft.trim();
    const resolvedScopeId =
      scopeType === 'company'
        ? trimmedCompanyId
        : scopeType === 'organization'
          ? trimmedOrganizationId
          : trimmedTeamId;

    if (!trimmedCompanyId) {
      setRegisterDeviceError('Company ID is required.');
      return;
    }
    if (!trimmedDeviceName) {
      setRegisterDeviceError('Device name is required.');
      return;
    }
    if (scopeType === 'organization' && !trimmedOrganizationId) {
      setRegisterDeviceError('Organization ID is required for organization scope.');
      return;
    }
    if (scopeType === 'team' && !trimmedOrganizationId) {
      setRegisterDeviceError('Organization ID is required for team scope.');
      return;
    }
    if (scopeType === 'team' && !trimmedTeamId) {
      setRegisterDeviceError('Team ID is required for team scope.');
      return;
    }

    setRegisterDeviceBusy(true);
    setRegisterDeviceError(null);
    try {
      const resolvedDeviceName = await persistRemoteDeviceName(trimmedDeviceName);
      const response = await typedApi.call<{
        success?: boolean;
        error?: string;
        message?: string;
      }>({
        method: 'POST',
        path: '/oauth/remote-devices/scoped',
        body: {
          deviceId: localStatus.deviceId,
          deviceName: resolvedDeviceName,
          tunnelUrl: localStatus.tunnelUrl,
          enabled: true,
          scopeType,
          scopeId: resolvedScopeId,
          companyId: trimmedCompanyId,
          ...(trimmedOrganizationId ? { organizationId: trimmedOrganizationId } : {}),
          ...(trimmedTeamId ? { teamId: trimmedTeamId } : {}),
        },
      });

      if (!response?.success) {
        throw new Error(response?.error || response?.message || 'Failed to register scoped device');
      }

      await refreshRemoteDeviceRegistrations();
      setShowRegisterDeviceDialog(false);
    } catch (err) {
      setRegisterDeviceError(
        err instanceof Error ? err.message : 'Failed to register scoped device'
      );
    } finally {
      setRegisterDeviceBusy(false);
    }
  }, [
    deviceNameDraft,
    availableScopeTypes.length,
    isAglitEmployee,
    persistRemoteDeviceName,
    refreshRemoteDeviceRegistrations,
    remoteUserAccessStatus,
    scopeCompanyId,
    scopeOrganizationId,
    scopeTeamId,
    scopeType,
  ]);

  const filters = useMemo<FilterPill[]>(
    () => [
      {
        id: 'all',
        label: 'All',
        count: sessions.length + currentDeviceShares.length,
      },
      {
        id: 'sessions',
        label: t('security.sessions.activeSessions'),
        count: sessions.length,
      },
      {
        id: 'devices',
        label: 'Shared scopes',
        count: currentDeviceShares.length,
      },
    ],
    [currentDeviceShares.length, sessions.length, t]
  );

  const detailActions = useMemo<ActionConfig[]>(() => {
    if (!selectedItem) {
      return [];
    }
    if (selectedItem.kind === 'session') {
      return [
        {
          id: 'revoke-session',
          label: t('common.action.revokeAccess'),
          variant: 'secondary',
          disabled:
            revokingSessionId !== null && revokingSessionId !== selectedItem.session.sessionId,
          loading: revokingSessionId === selectedItem.session.sessionId,
          onClick: () => handleRevokeSession(selectedItem.session.sessionId),
        },
      ];
    }
    if (
      selectedItem.registration.registrationType !== 'scoped' ||
      !selectedItem.registration.scopeType ||
      !selectedItem.registration.scopeId
    ) {
      return [];
    }
    return [
      {
        id: 'revoke-device-share',
        label: 'Revoke shared status',
        variant: 'secondary',
        disabled: revokingDeviceShareId !== null && revokingDeviceShareId !== selectedItem.id,
        loading: revokingDeviceShareId === selectedItem.id,
        onClick: () => handleRevokeScopedDevice(selectedItem.registration),
      },
    ];
  }, [
    handleRevokeScopedDevice,
    handleRevokeSession,
    revokingDeviceShareId,
    revokingSessionId,
    selectedItem,
    t,
  ]);

  const deviceChallenges = useMemo(
    () =>
      selectedItem?.kind === 'session'
        ? pendingChallenges.filter(
            challenge => challenge.deviceFingerprint === selectedItem.session.deviceFingerprint
          )
        : [],
    [pendingChallenges, selectedItem]
  );

  const detailTabs = useMemo(() => {
    if (!selectedItem) {
      return [];
    }
    if (selectedItem.kind === 'session') {
      return [
        {
          id: 'overview',
          label: t('security.sessions.sessionDetails'),
          component: SessionOverviewTab,
          additionalProps: {
            formatDateTime,
            twoFactorRequired,
            challenges: deviceChallenges,
            onCancelChallenge: handleCancelChallenge,
            cancellingChallengeId,
          },
        },
      ];
    }
    return [
      {
        id: 'overview',
        label: 'Shared access details',
        component: DeviceRegistrationOverviewTab,
        additionalProps: {
          formatDateTime,
        },
      },
    ];
  }, [
    cancellingChallengeId,
    deviceChallenges,
    handleCancelChallenge,
    twoFactorRequired,
    selectedItem,
    t,
  ]);

  const sessionTitleIcon = selectedItem
    ? selectedItem.kind === 'session'
      ? resolveDeviceIcon(selectedItem.session, 'h-5 w-5 text-slate-300')
      : resolveDeviceRegistrationIcon(selectedItem.registration, 'h-5 w-5 text-slate-300')
    : undefined;

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedItemId} onBack={() => setSelectedItemId(null)}>
        <SearchList<SecurityListItem>
          sections={filteredSections}
          selectedId={selectedItemId}
          onSelect={handleSelectItem}
          loading={loading}
          error={error}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('security.sessions.searchPlaceholder')}
          filters={filters}
          activeFilter={activeFilter}
          onFilterChange={setActiveFilter}
          pageTitle={t('common.nav.sessions')}
          pageDescription={t('security.sessions.pageDescription')}
          emptyStateTitle="No security activity yet"
          emptyStateDescription="Remote sessions and this device's scoped shares will appear here."
          noResultsTitle={t('security.sessions.noResultsTitle')}
          noResultsDescription={t('security.sessions.noResultsDescription')}
          titleAction={<DocsButton onClick={handleOpenSessionDocs} />}
          headerActions={
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleOpenRegisterDeviceDialog}
                className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30 focus:outline-none focus:ring-2 focus:ring-sky-400/50"
              >
                <Plus className="h-4 w-4" />
                <span>Register device</span>
              </button>
              <button
                type="button"
                onClick={() => void handleRevokeAllSessions()}
                disabled={sessions.length === 0 || revokingAll}
                className="inline-flex items-center gap-2 rounded-full border border-rose-400/40 px-3 py-1.5 text-sm font-medium text-rose-100 transition hover:border-rose-300 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                title={t('security.sessions.revokeAllSessions')}
              >
                <ShieldX className="h-4 w-4" />
                <span>
                  {revokingAll ? t('common.status.revoking') : t('common.action.revokeAll')}
                </span>
              </button>
            </div>
          }
        />

        <DetailView<SecurityListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={detailActions}
          title={
            selectedItem?.name ??
            (activeFilter === 'devices' ? 'Device share' : t('security.sessions.session'))
          }
          titleIcon={sessionTitleIcon}
          subtitle={
            selectedItem
              ? selectedItem.kind === 'session'
                ? t('security.sessions.lastActive', {
                    time: formatDateTime(
                      selectedItem.session.lastAccessedAt ?? selectedItem.session.createdAt
                    ),
                  })
                : buildDeviceRegistrationDescription(selectedItem.registration)
              : undefined
          }
          emptyStateTitle="Select a session or shared scope"
          emptyStateDescription="Choose a security entry to inspect details and available actions."
          onBack={() => setSelectedItemId(null)}
        />
      </SearchListLayout>

      {showRegisterDeviceDialog && (
        <Dialog
          isOpen={showRegisterDeviceDialog}
          onClose={handleCloseRegisterDeviceDialog}
          maxWidth="2xl"
        >
          <div className="space-y-6 p-6 text-sm text-slate-200">
            <div>
              <h2 className="text-xl font-semibold text-white">Register this device to a scope</h2>
              <p className="mt-1 text-slate-400">
                Publish the current desktop device into a company, organization, or team scope.
              </p>
            </div>

            <div className="rounded-2xl border border-slate-800/60 bg-slate-950/60 p-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <InfoRow
                  label="Device"
                  value={remoteUserAccessStatus?.deviceName || 'This device'}
                />
                <InfoRow
                  label="Anywhere Access"
                  value={
                    remoteUserAccessStatus?.tunnelUrl ? 'Enabled' : 'Enable Anywhere Access first'
                  }
                />
              </div>
              {remoteUserAccessStatus?.tunnelUrl ? (
                <p className="mt-3 break-all text-xs text-slate-400">
                  Tunnel: {remoteUserAccessStatus.tunnelUrl}
                </p>
              ) : (
                <p className="mt-3 text-xs text-amber-300">
                  The current machine needs an active remote-access tunnel before it can be shared.
                </p>
              )}
              <label className="mt-4 block space-y-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  Device name
                </span>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <input
                    type="text"
                    value={deviceNameDraft}
                    onChange={event => setDeviceNameDraft(event.target.value)}
                    placeholder={remoteUserAccessStatus?.deviceName || 'This computer'}
                    className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none transition focus:border-sky-400"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveDeviceName()}
                    disabled={
                      deviceNameSaving ||
                      deviceNameDraft.trim().length === 0 ||
                      deviceNameDraft.trim() === (remoteUserAccessStatus?.deviceName || '').trim()
                    }
                    className="inline-flex items-center justify-center rounded-full border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {deviceNameSaving ? 'Saving…' : 'Save name'}
                  </button>
                </div>
                <p className="text-xs text-slate-500">
                  This label is shown in remote approvals, session lists, and the mobile computer
                  picker.
                </p>
              </label>
            </div>

            {!isAglitEmployee && availableScopeTypes.length === 0 ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-amber-100">
                You do not have company, organization, or team admin access on this account.
              </div>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  Scope type
                </span>
                <select
                  value={scopeType}
                  onChange={event => setScopeType(event.target.value as RemoteDeviceScopeType)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none transition focus:border-sky-400"
                >
                  {(isAglitEmployee
                    ? (['company', 'organization', 'team'] as RemoteDeviceScopeType[])
                    : availableScopeTypes
                  ).map(value => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-2">
                <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                  Company ID
                </span>
                {isAglitEmployee ? (
                  <input
                    type="text"
                    value={scopeCompanyId}
                    onChange={event => setScopeCompanyId(event.target.value)}
                    placeholder="company.example"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none transition focus:border-sky-400"
                  />
                ) : (
                  <select
                    value={scopeCompanyId}
                    onChange={event => setScopeCompanyId(event.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none transition focus:border-sky-400"
                  >
                    {manageableCompanyIds.map(companyId => (
                      <option key={companyId} value={companyId}>
                        {companyId}
                      </option>
                    ))}
                  </select>
                )}
              </label>

              {scopeType !== 'company' && (
                <label className="space-y-2">
                  <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                    Organization ID
                  </span>
                  {isAglitEmployee ? (
                    <input
                      type="text"
                      value={scopeOrganizationId}
                      onChange={event => setScopeOrganizationId(event.target.value)}
                      placeholder="engineering"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none transition focus:border-sky-400"
                    />
                  ) : (
                    <select
                      value={scopeOrganizationId}
                      onChange={event => setScopeOrganizationId(event.target.value)}
                      disabled={companyOverviewLoading || allowedOrganizationIds.length === 0}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none transition focus:border-sky-400 disabled:opacity-50"
                    >
                      {allowedOrganizationIds.map(organizationId => (
                        <option key={organizationId} value={organizationId}>
                          {organizationId}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
              )}

              {scopeType === 'team' && (
                <label className="space-y-2">
                  <span className="block text-xs uppercase tracking-[0.25em] text-slate-500">
                    Team ID
                  </span>
                  {isAglitEmployee ? (
                    <input
                      type="text"
                      value={scopeTeamId}
                      onChange={event => setScopeTeamId(event.target.value)}
                      placeholder="platform"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none transition focus:border-sky-400"
                    />
                  ) : (
                    <select
                      value={scopeTeamId}
                      onChange={event => setScopeTeamId(event.target.value)}
                      disabled={companyOverviewLoading || allowedTeamOptions.length === 0}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none transition focus:border-sky-400 disabled:opacity-50"
                    >
                      {allowedTeamOptions.map(team => (
                        <option key={team.teamId} value={team.teamId}>
                          {team.teamId}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
              )}
            </div>

            {registerDeviceError ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-rose-100">
                {registerDeviceError}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={handleCloseRegisterDeviceDialog}
                className="rounded-full border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleRegisterScopedDevice()}
                disabled={
                  registerDeviceBusy ||
                  deviceNameSaving ||
                  deviceNameDraft.trim().length === 0 ||
                  !remoteUserAccessStatus?.tunnelUrl ||
                  (!isAglitEmployee && availableScopeTypes.length === 0)
                }
                className="inline-flex items-center gap-2 rounded-full border border-sky-400/40 px-4 py-2 text-sm font-medium text-sky-100 transition hover:border-sky-300 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Lock className="h-4 w-4" />
                <span>{registerDeviceBusy ? 'Registering…' : 'Register device'}</span>
              </button>
            </div>
          </div>
        </Dialog>
      )}

      {showSessionDocs && (
        <Dialog
          isOpen={showSessionDocs}
          onClose={handleCloseSessionDocs}
          maxWidth="3xl"
          headerContent={
            <div className="flex flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6">
              <div className="flex items-center gap-3">
                <Sparkles className="h-5 w-5 text-cyan-300" />
                <div>
                  <h2 className="text-xl font-semibold text-white">
                    {t('security.sessions.docsTitle')}
                  </h2>
                  <p className="text-xs text-slate-400">{t('security.sessions.docsDescription')}</p>
                </div>
              </div>
              <div>
                <div className="flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
                  {[
                    { id: 'overview', label: t('common.action.overview') },
                    { id: 'apis', label: t('common.action.apis') },
                  ].map(tab => {
                    const isActive = docsTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDocsTab(tab.id as 'overview' | 'apis')}
                        className={`flex-shrink-0 rounded-t-lg border-b-2 px-4 py-2 text-sm font-semibold transition ${
                          isActive
                            ? 'border-sky-400 text-sky-100'
                            : 'border-transparent text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          }
        >
          <div className="space-y-6 text-sm leading-relaxed text-blue-50/90">
            {docsTab === 'overview' && (
              <>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">
                    {t('security.sessions.whatAreSessions')}
                  </h3>
                  <p>{t('security.sessions.docs.whatAreSessionsDescription')}</p>
                </section>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">
                    {t('security.sessions.liveUpdates')}
                  </h3>
                  <p>{t('security.sessions.docs.liveUpdatesDescription')}</p>
                </section>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">
                    {t('security.sessions.securityActions')}
                  </h3>
                  <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                    <li>
                      <span className="font-semibold text-white">
                        {t('security.sessions.revokeAccess')}
                      </span>{' '}
                      {t('security.sessions.docs.revokeAccessDescription')}
                    </li>
                    <li>
                      <span className="font-semibold text-white">
                        {t('security.sessions.twoFactorChallenges')}
                      </span>{' '}
                      {t('security.sessions.docs.twoFactorChallengesDescription')}
                    </li>
                    <li>
                      <span className="font-semibold text-white">
                        {t('security.sessions.locationTracking')}
                      </span>{' '}
                      {t('security.sessions.docs.locationTrackingDescription')}
                    </li>
                  </ul>
                </section>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">
                    {t('security.sessions.requestSigning')}
                  </h3>
                  <p>
                    {t('security.sessions.docs.requestSigningDescriptionPrefix')}{' '}
                    <ShieldCheck className="inline-block h-3.5 w-3.5 text-emerald-400" /> shield
                    {t('security.sessions.docs.requestSigningDescriptionSuffix')}
                  </p>
                </section>
                <p className="text-xs text-slate-400">
                  {t('security.sessions.docs.historyDescription')}
                </p>
              </>
            )}
            {docsTab === 'apis' && (
              <>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('security.sessions.docs.apis.listActiveSessionsTitle')}
                  </h3>
                  <p>{t('security.sessions.docs.apis.listActiveSessionsDescription')}</p>
                  <DocsExamples
                    baseUrl={sessionsApiBaseUrl}
                    operationIds={securityOperationIds.list}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">
                    {t('security.sessions.docs.apis.listActiveSessionsHintPrefix')}{' '}
                    <code className="text-sky-200">sessions</code>{' '}
                    {t('security.sessions.docs.apis.listActiveSessionsHintMiddle')}{' '}
                    <code className="text-sky-200">challenges</code>{' '}
                    {t('security.sessions.docs.apis.listActiveSessionsHintSuffix')}
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('security.sessions.docs.apis.streamSessionUpdatesTitle')}
                  </h3>
                  <p>{t('security.sessions.docs.apis.streamSessionUpdatesDescription')}</p>
                  <DocsExamples
                    baseUrl={sessionsApiBaseUrl}
                    operationIds={securityOperationIds.stream}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">
                    {t('security.sessions.docs.apis.streamSessionUpdatesHintPrefix')}{' '}
                    <code className="text-sky-200">session_created</code>,{' '}
                    <code className="text-sky-200">session_updated</code>,{' '}
                    {t('security.sessions.docs.apis.streamSessionUpdatesHintMiddle')}{' '}
                    <code className="text-sky-200">session_revoked</code>.
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('security.sessions.docs.apis.revokeSessionTitle')}
                  </h3>
                  <p>
                    {t('security.sessions.docs.apis.revokeSessionDescriptionPrefix')}{' '}
                    <code className="text-sky-200">SESSION_ID</code>{' '}
                    {t('security.sessions.docs.apis.revokeSessionDescriptionSuffix')}
                  </p>
                  <DocsExamples
                    baseUrl={sessionsApiBaseUrl}
                    operationIds={securityOperationIds.revoke}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">
                    {t('security.sessions.docs.apis.revokeSessionHintPrefix')}{' '}
                    <code className="text-sky-200">204 No Content</code>{' '}
                    {t('security.sessions.docs.apis.revokeSessionHintSuffix')}
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('security.sessions.docs.apis.cancelChallengeTitle')}
                  </h3>
                  <p>
                    {t('security.sessions.docs.apis.cancelChallengeDescriptionPrefix')}{' '}
                    <code className="text-sky-200">CHALLENGE_ID</code>{' '}
                    {t('security.sessions.docs.apis.cancelChallengeDescriptionSuffix')}
                  </p>
                  <DocsExamples
                    baseUrl={sessionsApiBaseUrl}
                    operationIds={securityOperationIds.cancel}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">
                    {t('security.sessions.docs.apis.cancelChallengeHint')}
                  </p>
                </section>
              </>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
