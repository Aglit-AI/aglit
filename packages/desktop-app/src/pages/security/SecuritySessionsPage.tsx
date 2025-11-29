import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  RemoteClientSession,
  RemoteSessionLocation,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
} from '@aglit-ai/types';
import {
  BookOpen,
  Key,
  Laptop,
  MapPin,
  RefreshCcw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tablet,
} from 'lucide-react';

import { CopyableCodeSnippet } from '../../components/CopyableCodeSnippet';
import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  SearchList,
  SearchListLayout,
} from '../../components/layouts';
import { getApiBaseUrl } from '../../config/api';
import api from '../../hooks/api';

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
    <p className="text-[11px] uppercase tracking-[0.3em] text-neutral-500 dark:text-neutral-400">
      {label}
    </p>
    <p className="mt-1 text-sm font-medium text-neutral-800 dark:text-neutral-100">{value}</p>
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

const formatLocationLabel = (location?: RemoteSessionLocation | null): string => {
  if (!location) {
    return 'Unknown location';
  }
  const parts = [location.city, location.region, formatCountryName(location.country)]
    .filter(part => typeof part === 'string' && part.trim().length > 0)
    .map(part => part!.trim());
  if (parts.length > 0) {
    return parts.join(', ');
  }
  return formatCountryName(location.country) ?? 'Unknown location';
};

const hasLocationCoordinates = (location?: RemoteSessionLocation | null): boolean => {
  return typeof location?.latitude === 'number' && typeof location?.longitude === 'number';
};

const buildLocationDetails = (session: RemoteClientSession) => {
  const details: { label: string; value: string }[] = [];
  if (session.ipAddress && session.ipAddress.trim().length > 0) {
    details.push({ label: 'Last known IP', value: session.ipAddress.trim() });
  }
  if (session.location?.timezone) {
    details.push({ label: 'Timezone', value: session.location.timezone });
  }
  if (typeof session.location?.accuracyRadiusKm === 'number') {
    details.push({ label: 'Accuracy radius', value: `${session.location.accuracyRadiusKm} km` });
  }
  if (hasLocationCoordinates(session.location)) {
    details.push({
      label: 'Coordinates',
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
  const session = item.session;
  const locationLabel = formatLocationLabel(session.location);
  const deviceChallenges = challenges.filter(
    challenge => challenge.deviceFingerprint === session.deviceFingerprint
  );
  const locationDetails = buildLocationDetails(session);

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title="Device location"
        description="Approximate city based on the most recent IP we saw from this device."
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-lg font-semibold text-blue-100">
            <MapPin className="h-5 w-5 text-blue-300" />
            <span>{locationLabel}</span>
          </div>
          <div className="rounded-2xl border border-neutral-200/60 bg-white/70 p-4 text-sm text-neutral-600 dark:border-neutral-700/60 dark:bg-neutral-900/40 dark:text-neutral-300">
            <p>
              {session.ipAddress ? `Last IP ${session.ipAddress}` : 'IP address unavailable yet.'}
              {session.lastAccessedAt || session.createdAt ? (
                <> · Last active {formatDateTime(session.lastAccessedAt ?? session.createdAt)}</>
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
          <p className="text-[11px] text-neutral-500">
            {session.location?.resolvedAt
              ? `Location updated ${formatDateTime(session.location.resolvedAt)}`
              : 'Location updates after the device reconnects from a public network.'}
          </p>
        </div>
      </DetailSectionCard>

      {deviceChallenges.length > 0 && (
        <DetailSectionCard
          title="Pending verification codes"
          description="These approval prompts are waiting in the desktop app."
        >
          <ul className="space-y-3">
            {deviceChallenges.map(challenge => (
              <li
                key={challenge.challengeId}
                className="flex items-start justify-between rounded-xl border border-blue-500/20 bg-blue-500/5 px-4 py-3"
              >
                <div>
                  <p className="text-sm font-medium text-blue-100">
                    Requested {formatDateTime(challenge.createdAt)}
                  </p>
                  <p className="text-xs text-blue-200/70">
                    Expires {formatDateTime(challenge.expiresAt)}
                  </p>
                  {challenge.userAgentSummary ? (
                    <p className="text-[11px] text-blue-200/60">
                      Client: {challenge.userAgentSummary}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => onCancelChallenge(challenge.challengeId)}
                  disabled={cancellingChallengeId === challenge.challengeId}
                  className="rounded-full border border-blue-400/40 px-3 py-1.5 text-xs font-medium text-blue-100 transition hover:border-blue-300 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {cancellingChallengeId === challenge.challengeId ? 'Cancelling…' : 'Cancel'}
                </button>
              </li>
            ))}
          </ul>
        </DetailSectionCard>
      )}

      <DetailSectionCard
        title="Request signing"
        description="Cryptographic signatures prevent unauthorized command execution."
      >
        <div className="space-y-3">
          {session.signingPublicKey ? (
            <>
              <div className="flex items-center gap-2 text-sm font-medium text-emerald-400">
                <ShieldCheck className="h-4 w-4" />
                <span>Request signing enabled</span>
              </div>
              <div className="rounded-xl border border-neutral-200/60 bg-white/70 p-3 dark:border-neutral-700/60 dark:bg-neutral-900/40">
                <div className="grid gap-3 sm:grid-cols-2">
                  <InfoRow label="Algorithm" value={session.signingKeyAlgorithm ?? 'Ed25519'} />
                  <InfoRow
                    label="Public key"
                    value={
                      <span className="font-mono text-xs break-all">
                        {session.signingPublicKey.substring(0, 16)}…
                        {session.signingPublicKey.substring(session.signingPublicKey.length - 8)}
                      </span>
                    }
                  />
                </div>
              </div>
              <p className="text-[11px] text-neutral-500">
                All mutating requests from this device are cryptographically signed. Invalid
                signatures are automatically rejected.
              </p>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 text-sm font-medium text-amber-400">
                <Key className="h-4 w-4" />
                <span>Request signing not configured</span>
              </div>
              <p className="text-xs text-neutral-500">
                This session was created before request signing was enabled, or the client browser
                does not support Ed25519. Requests are authenticated by session token only.
              </p>
            </>
          )}
        </div>
      </DetailSectionCard>

      {!twoFactorRequired ? (
        <DetailSectionCard title="Two-factor status">
          <p className="text-xs text-neutral-500">
            Two-factor verification is disabled. Remote devices connect without prompting for a
            code.
          </p>
        </DetailSectionCard>
      ) : null}
    </div>
  );
};

const buildSessionItems = (sessions: RemoteClientSession[]): SessionListItem[] =>
  sessions.map(session => ({
    id: session.sessionId,
    name: session.deviceLabel || 'Unnamed device',
    description:
      session.userAgentSummary ||
      (session.userAgent && session.userAgent.trim().length > 0
        ? session.userAgent
        : session.userEmail) ||
      'Remote session',
    createdAt: session.createdAt,
    lastUsed: session.lastAccessedAt ?? session.createdAt,
    isActive: session.status === 'active',
    session,
  }));

export function SecuritySessionsPage() {
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [pendingChallenges, setPendingChallenges] = useState<RemoteTwoFactorChallenge[]>([]);
  const [twoFactorRequired, setTwoFactorRequired] = useState(true);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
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

  const listSessionsCurl = useMemo(
    () => `curl -X GET ${sessionsApiBaseUrl}/system/security/remote-sessions`,
    [sessionsApiBaseUrl]
  );

  const streamSessionsCurl = useMemo(
    () => `curl -N ${sessionsApiBaseUrl}/system/security/remote-sessions/stream`,
    [sessionsApiBaseUrl]
  );

  const revokeSessionCurl = useMemo(
    () => `curl -X DELETE ${sessionsApiBaseUrl}/system/security/remote-sessions/SESSION_ID`,
    [sessionsApiBaseUrl]
  );

  const cancelChallengeCurl = useMemo(
    () => `curl -X DELETE ${sessionsApiBaseUrl}/system/security/remote-challenges/CHALLENGE_ID`,
    [sessionsApiBaseUrl]
  );

  const applySummary = useCallback((summary: RemoteSessionSummary) => {
    const items = buildSessionItems(summary.sessions ?? []);
    setSessions(items);
    setPendingChallenges(summary.challenges ?? []);
    // Only clear selection if currently selected session no longer exists
    setSelectedSessionId(prev => {
      if (prev && items.some(item => item.id === prev)) {
        return prev;
      }
      return null;
    });
  }, []);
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
      const response = await api.call<{
        success: boolean;
        summary: RemoteSessionSummary;
        twoFactorRequired?: boolean;
      }>({
        method: 'GET',
        path: '/system/security/remote-sessions',
      });

      if (!response?.success || !response.summary) {
        setError('Unable to load remote sessions.');
        return;
      }

      applySummary(response.summary);
      setTwoFactorRequired(response.twoFactorRequired !== false);
      setError(null);
    } catch (err) {
      console.error('❌ Failed to load remote sessions:', err);
      setError(err instanceof Error ? err.message : 'Unable to load remote sessions.');
    } finally {
      setLoading(false);
    }
  }, [applySummary]);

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
        const response = await api.call<{
          success: boolean;
          summary: RemoteSessionSummary;
        }>({
          method: 'DELETE',
          path: `/system/security/remote-sessions/${encodeURIComponent(sessionId)}`,
        });

        if (!response?.success || !response.summary) {
          throw new Error('Failed to revoke session');
        }

        applySummary(response.summary);
      } catch (err) {
        console.error('❌ Failed to revoke remote session:', err);
        alert(err instanceof Error ? err.message : 'Failed to revoke remote session');
      } finally {
        setRevokingSessionId(null);
      }
    },
    [applySummary]
  );

  const handleCancelChallenge = useCallback(
    async (challengeId: string) => {
      setCancellingChallengeId(challengeId);
      try {
        const response = await api.call<{
          success: boolean;
          summary: RemoteSessionSummary;
        }>({
          method: 'DELETE',
          path: `/system/security/remote-challenges/${encodeURIComponent(challengeId)}`,
        });

        if (!response?.success || !response.summary) {
          throw new Error('Failed to cancel challenge');
        }

        applySummary(response.summary);
      } catch (err) {
        console.error('❌ Failed to cancel remote challenge:', err);
        alert(err instanceof Error ? err.message : 'Failed to cancel challenge');
      } finally {
        setCancellingChallengeId(null);
      }
    },
    [applySummary]
  );

  const filters = useMemo<FilterPill[]>(
    () => [
      {
        id: 'all',
        label: 'Active Sessions',
        count: sessions.length,
      },
    ],
    [sessions.length]
  );

  const renderSessionListItem = useCallback(
    (item: SessionListItem, isSelected: boolean, onClick: () => void) => {
      const lastActiveText = formatDateTime(item.session.lastAccessedAt ?? item.session.createdAt);
      return (
        <button
          type="button"
          onClick={onClick}
          className={`w-full rounded-2xl border px-4 py-3 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
            isSelected
              ? 'border-blue-400/70 bg-white/90 text-neutral-900 shadow-md dark:border-blue-500/60 dark:bg-neutral-900/80 dark:text-neutral-50'
              : 'border-neutral-200/40 bg-white/40 text-neutral-700 hover:border-blue-200 hover:bg-white/70 dark:border-neutral-700/40 dark:bg-neutral-900/30 dark:text-neutral-200 dark:hover:border-blue-500/40'
          }`}
        >
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                isSelected
                  ? 'bg-blue-500/10 text-blue-500 dark:bg-blue-500/20 dark:text-blue-200'
                  : 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-300'
              }`}
            >
              {resolveDeviceIcon(item.session)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <p className="text-sm font-semibold leading-tight">{item.name}</p>
                {item.session.signingPublicKey && (
                  <span title="Request signing enabled">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
                  </span>
                )}
              </div>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Last active {lastActiveText}
              </p>
              {item.session.userAgentSummary ? (
                <p className="mt-1 truncate text-xs text-neutral-500 dark:text-neutral-400">
                  {item.session.userAgentSummary}
                </p>
              ) : null}
            </div>
          </div>
        </button>
      );
    },
    [formatDateTime]
  );

  const detailActions = useMemo<ActionConfig[]>(() => {
    if (!selectedItem) {
      return [];
    }
    return [
      {
        id: 'revoke-session',
        label: 'Revoke Access',
        variant: 'secondary',
        disabled: revokingSessionId !== null && revokingSessionId !== selectedItem.id,
        loading: revokingSessionId === selectedItem.id,
        onClick: () => handleRevokeSession(selectedItem.id),
      },
    ];
  }, [handleRevokeSession, revokingSessionId, selectedItem]);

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
        label: 'Session details',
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
  ]);

  const sidebarDescription = twoFactorRequired
    ? 'Two-factor verification is required before new mobile and web clients can connect.'
    : 'Two-factor verification is disabled. Remote clients connect without a 2FA prompt.';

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
          searchPlaceholder="Search devices or email…"
          filters={filters}
          activeFilter={activeFilter}
          onFilterChange={setActiveFilter}
          emptyStateTitle="No active sessions"
          emptyStateDescription="Remote devices will appear here after completing 2FA."
          noResultsTitle="No sessions match your search"
          noResultsDescription="Try a different device name or email address."
          headerActions={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleOpenSessionDocs}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-sm font-medium text-slate-200 transition hover:border-sky-400/40 hover:text-sky-100 focus:outline-none focus:ring-2 focus:ring-sky-400/40"
              >
                <BookOpen size={14} />
                Documentation
              </button>
              <button
                type="button"
                onClick={() => void refreshSessions()}
                className="rounded-full border border-blue-400/40 p-2 text-blue-100 transition hover:border-blue-300 hover:text-white"
                title="Refresh sessions"
              >
                <RefreshCcw className="h-4 w-4" />
              </button>
            </div>
          }
        />

        <DetailView<SessionListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={detailActions}
          title={selectedItem?.name ?? 'Session'}
          titleIcon={sessionTitleIcon}
          subtitle={
            selectedItem
              ? `Last active ${formatDateTime(
                  selectedItem.session.lastAccessedAt ?? selectedItem.session.createdAt
                )}`
              : undefined
          }
          emptyStateTitle="Select a session to view details"
          emptyStateDescription="Choose an active session from the sidebar to inspect activity."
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
                  <h2 className="text-xl font-semibold text-white">Sessions reference</h2>
                  <p className="text-xs text-slate-400">
                    Device inventory for every client that authenticates with the desktop app.
                  </p>
                </div>
              </div>
              <div>
                <div className="flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
                  {[
                    { id: 'overview', label: 'Overview' },
                    { id: 'apis', label: 'APIs' },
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
                  Historical entries stay until the device signs out or you revoke it manually. Use
                  the refresh icon if you pause the SSE connection during heavy debugging.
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
                  <CopyableCodeSnippet code={listSessionsCurl} language="bash" />
                  <p className="text-xs text-slate-400">
                    Returns <code className="text-sky-200">sessions</code> array and{' '}
                    <code className="text-sky-200">challenges</code> array. Each session includes
                    device fingerprint, IP, location, and timestamps.
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">Stream session updates</h3>
                  <p>Subscribe to real-time session changes via Server-Sent Events.</p>
                  <CopyableCodeSnippet code={streamSessionsCurl} language="bash" />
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
                  <CopyableCodeSnippet code={revokeSessionCurl} language="bash" />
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
                  <CopyableCodeSnippet code={cancelChallengeCurl} language="bash" />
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
