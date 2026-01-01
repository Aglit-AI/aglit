import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  BUILDER_SHORTCUT_COPY,
  RemoteClientSession,
  RemoteSessionLocation,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
} from '@aglit-ai/types';
import {
  Key,
  Laptop,
  MapPin,
  ShieldCheck,
  ShieldX,
  Smartphone,
  Sparkles,
  Tablet,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import { DocsButton } from '../../components/DocsButton';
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

interface SessionListItem extends BaseListItem {
  session: RemoteClientSession;
}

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

const buildSessionItems = (sessions: RemoteClientSession[], t: TypedTFunction): SessionListItem[] =>
  sessions.map(session => ({
    id: session.sessionId,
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
    session,
  }));

export function SecuritySessionsPage() {
  const { t } = useTypedTranslation();
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [pendingChallenges, setPendingChallenges] = useState<RemoteTwoFactorChallenge[]>([]);
  const [twoFactorRequired, setTwoFactorRequired] = useState(true);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);
  const [cancellingChallengeId, setCancellingChallengeId] = useState<string | null>(null);
  const [showSessionDocs, setShowSessionDocs] = useState(false);
  const [docsTab, setDocsTab] = useState<'overview' | 'apis'>('overview');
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
      setSelectedSessionId(prev => {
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

  const filteredSessions = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return sessions;
    }
    return sessions.filter(item => {
      const haystack = [item.name, item.description, item.session.userEmail]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [sessions, searchQuery]);

  // Clear selection if it no longer exists, but don't auto-select
  useEffect(() => {
    if (selectedSessionId && !filteredSessions.some(item => item.id === selectedSessionId)) {
      setSelectedSessionId(null);
    }
  }, [filteredSessions, selectedSessionId]);

  const selectedItem = useMemo(
    () => sessions.find(session => session.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId]
  );

  const handleSelectSession = useCallback((id: string) => {
    setSelectedSessionId(id);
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

  const filters = useMemo<FilterPill[]>(
    () => [
      {
        id: 'all',
        label: t('security.sessions.activeSessions'),
        count: sessions.length,
      },
    ],
    [sessions.length, t]
  );

  const detailActions = useMemo<ActionConfig[]>(() => {
    if (!selectedItem) {
      return [];
    }
    return [
      {
        id: 'revoke-session',
        label: t('common.action.revokeAccess'),
        variant: 'secondary',
        disabled: revokingSessionId !== null && revokingSessionId !== selectedItem.id,
        loading: revokingSessionId === selectedItem.id,
        onClick: () => handleRevokeSession(selectedItem.id),
      },
    ];
  }, [handleRevokeSession, revokingSessionId, selectedItem, t]);

  const deviceChallenges = useMemo(
    () =>
      selectedItem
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
  }, [
    selectedItem,
    twoFactorRequired,
    deviceChallenges,
    handleCancelChallenge,
    cancellingChallengeId,
    t,
  ]);

  const sessionTitleIcon = selectedItem
    ? resolveDeviceIcon(selectedItem.session, 'h-5 w-5 text-slate-300')
    : undefined;

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedSessionId} onBack={() => setSelectedSessionId(null)}>
        <SearchList<SessionListItem>
          items={filteredSessions}
          selectedId={selectedSessionId}
          onSelect={handleSelectSession}
          loading={loading}
          error={error}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('security.sessions.searchPlaceholder')}
          filters={filters}
          activeFilter={activeFilter}
          onFilterChange={setActiveFilter}
          pageTitle={BUILDER_SHORTCUT_COPY['build-security-sessions'].title}
          pageDescription={BUILDER_SHORTCUT_COPY['build-security-sessions'].description}
          emptyStateTitle={t('security.sessions.noActiveSessions')}
          emptyStateDescription={t('security.sessions.noActiveSessionsDescription')}
          noResultsTitle={t('security.sessions.noResultsTitle')}
          noResultsDescription={t('security.sessions.noResultsDescription')}
          titleAction={<DocsButton onClick={handleOpenSessionDocs} />}
          headerActions={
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
          }
        />

        <DetailView<SessionListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={detailActions}
          title={selectedItem?.name ?? t('security.sessions.session')}
          titleIcon={sessionTitleIcon}
          subtitle={
            selectedItem
              ? t('security.sessions.lastActive', {
                  time: formatDateTime(
                    selectedItem.session.lastAccessedAt ?? selectedItem.session.createdAt
                  ),
                })
              : undefined
          }
          emptyStateTitle={t('security.sessions.selectSessionTitle')}
          emptyStateDescription={t('security.sessions.selectSessionDescription')}
          onBack={() => setSelectedSessionId(null)}
        />
      </SearchListLayout>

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
                  <h3 className="text-base font-semibold text-sky-200 mb-2">What are sessions?</h3>
                  <p>
                    The <strong>Sessions</strong> page is a live feed of every browser, desktop, or
                    mobile device that has connected to your desktop app. Each entry tracks the
                    device fingerprint, recent IP, approximate location, and any pending two-factor
                    prompts so you can quickly revoke compromised hardware.
                  </p>
                </section>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">Live updates</h3>
                  <p>
                    Updates arrive through the streaming endpoint, which means the list mirrors what
                    Anywhere Access clients see. If a teammate reports an unknown login, search here
                    by email or city and revoke the matching session before auditing the host.
                  </p>
                </section>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">Security actions</h3>
                  <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                    <li>
                      <span className="font-semibold text-white">Revoke access.</span> Immediately
                      terminates the session and forces the device to re-authenticate.
                    </li>
                    <li>
                      <span className="font-semibold text-white">Two-factor challenges.</span>{' '}
                      Pending 2FA prompts appear inline. Cancel suspicious challenges to block
                      unauthorized access attempts.
                    </li>
                    <li>
                      <span className="font-semibold text-white">Location tracking.</span>{' '}
                      Approximate city and IP address help identify suspicious login patterns.
                    </li>
                  </ul>
                </section>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">Request signing</h3>
                  <p>
                    Sessions created after 2FA verification include an Ed25519 signing key. The
                    client generates a keypair during authentication—the private key stays in the
                    browser's IndexedDB (non-extractable), while the public key is registered with
                    the session. Every mutating request is signed with a unique nonce, preventing
                    replay attacks and ensuring only the original authenticated browser can issue
                    commands. Sessions with signing enabled show a{' '}
                    <ShieldCheck className="inline-block h-3.5 w-3.5 text-emerald-400" /> shield
                    icon.
                  </p>
                </section>
                <p className="text-xs text-slate-400">
                  Historical entries stay until the device signs out or you revoke it manually. The
                  list updates automatically as sessions change.
                </p>
              </>
            )}
            {docsTab === 'apis' && (
              <>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">List active sessions</h3>
                  <p>
                    Fetch a snapshot of all authenticated devices and pending two-factor challenges.
                  </p>
                  <DocsExamples
                    baseUrl={sessionsApiBaseUrl}
                    operationIds={securityOperationIds.list}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">
                    Returns <code className="text-sky-200">sessions</code> array and{' '}
                    <code className="text-sky-200">challenges</code> array. Each session includes
                    device fingerprint, IP, location, and timestamps.
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">Stream session updates</h3>
                  <p>Subscribe to real-time session changes via Server-Sent Events.</p>
                  <DocsExamples
                    baseUrl={sessionsApiBaseUrl}
                    operationIds={securityOperationIds.stream}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">
                    Events include <code className="text-sky-200">session_created</code>,{' '}
                    <code className="text-sky-200">session_updated</code>, and{' '}
                    <code className="text-sky-200">session_revoked</code>.
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">Revoke a session</h3>
                  <p>
                    Immediately terminate a device session and invalidate its authentication token.
                    Replace <code className="text-sky-200">SESSION_ID</code> with the target
                    session.
                  </p>
                  <DocsExamples
                    baseUrl={sessionsApiBaseUrl}
                    operationIds={securityOperationIds.revoke}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">
                    Returns <code className="text-sky-200">204 No Content</code> on success. The
                    device will need to re-authenticate to regain access.
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">Cancel 2FA challenge</h3>
                  <p>
                    Reject a pending two-factor authentication request. Replace{' '}
                    <code className="text-sky-200">CHALLENGE_ID</code> with the target challenge.
                  </p>
                  <DocsExamples
                    baseUrl={sessionsApiBaseUrl}
                    operationIds={securityOperationIds.cancel}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">
                    Use this to block suspicious authentication attempts before they complete.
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
