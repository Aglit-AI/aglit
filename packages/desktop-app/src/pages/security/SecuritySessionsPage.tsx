import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  RemoteClientSession,
  RemoteSessionLocation,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
} from '@aglit-ai/types';
import { Laptop, MapPin, RefreshCcw, Smartphone, Tablet } from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  ListSidebar,
  TwoPaneLayout,
} from '../../components/layouts';
import api from '../../hooks/api';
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

const buildOsmTileUrl = (latitude: number, longitude: number, zoom: number): string => {
  const latRad = (latitude * Math.PI) / 180;
  const n = 2 ** zoom;
  const rawX = ((longitude + 180) / 360) * n;
  const rawY =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const x = Math.min(Math.max(Math.floor(rawX), 0), n - 1);
  const y = Math.min(Math.max(Math.floor(rawY), 0), n - 1);
  return `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`;
};

const SessionLocationMap = ({ location }: { location: RemoteSessionLocation }) => {
  const [mapFailed, setMapFailed] = useState(false);

  if (!hasLocationCoordinates(location)) {
    return null;
  }
  const latitude = location.latitude!;
  const longitude = location.longitude!;
  const zoom = location.accuracyRadiusKm && location.accuracyRadiusKm < 50 ? 6 : 4;
  const mapUrl = buildOsmTileUrl(latitude, longitude, zoom);

  if (mapFailed) {
    return (
      <div className="rounded-2xl border border-blue-500/30 bg-blue-500/5 px-4 py-6 text-sm text-blue-100/80">
        Map tiles couldn’t load (offline or blocked). Showing city text only.
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-2xl border border-blue-500/30 bg-blue-500/5">
      <img
        src={mapUrl}
        alt={`Map showing device near ${formatLocationLabel(location)}`}
        className="h-64 w-full object-cover"
        loading="lazy"
        onError={() => setMapFailed(true)}
      />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="flex flex-col items-center gap-1">
          <span className="h-4 w-4 rounded-full border-2 border-white bg-red-500 shadow-lg" />
          <span className="text-[10px] font-semibold uppercase tracking-[0.3em] text-white drop-shadow">
            {formatLocationLabel(location)}
          </span>
        </div>
      </div>
      <div className="border-t border-blue-500/20 bg-blue-950/30 px-4 py-2 text-[10px] uppercase tracking-[0.3em] text-blue-200/60">
        Map tiles © OpenStreetMap contributors
      </div>
    </div>
  );
};

const resolveDeviceIcon = (session: RemoteClientSession) => {
  const ua = `${session.userAgent ?? ''} ${session.userAgentSummary ?? ''}`.toLowerCase();
  if (ua.includes('ipad') || ua.includes('tablet')) {
    return <Tablet className="h-5 w-5" />;
  }
  if (ua.includes('iphone') || ua.includes('android') || ua.includes('mobile')) {
    return <Smartphone className="h-5 w-5" />;
  }
  return <Laptop className="h-5 w-5" />;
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
  const locationHasCoordinates = hasLocationCoordinates(session.location);
  const deviceChallenges = challenges.filter(
    challenge => challenge.deviceFingerprint === session.deviceFingerprint
  );

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title="Device location"
        description="Approximate city for this device based on the last known IP."
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-lg font-semibold text-blue-100">
            <MapPin className="h-5 w-5 text-blue-300" />
            <span>{locationLabel}</span>
          </div>
          {session.ipAddress ? (
            <p className="text-xs text-neutral-400">
              Last IP {session.ipAddress} · Last active {formatDateTime(session.lastAccessedAt ?? session.createdAt)}
            </p>
          ) : null}
          {locationHasCoordinates && session.location ? (
            <SessionLocationMap location={session.location} />
          ) : (
            <div className="rounded-2xl border border-dashed border-blue-500/30 bg-blue-500/5 px-4 py-5 text-sm text-blue-100/70">
              <p>We can’t render a map yet because the IP was private or missing.</p>
              <p className="text-[11px] uppercase tracking-[0.3em] text-blue-200/80 mt-2">
                Location refreshes when the device reconnects from a public network.
              </p>
            </div>
          )}
          <div className="text-[11px] text-neutral-500">
            {session.location?.resolvedAt
              ? `Location updated ${formatDateTime(session.location.resolvedAt)}`
              : 'Location updates after the device connects again.'}
          </div>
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

      {!twoFactorRequired ? (
        <DetailSectionCard title="Two-factor status">
          <p className="text-xs text-neutral-500">
            Two-factor verification is disabled. Remote devices connect without prompting for a code.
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
      (session.userAgent && session.userAgent.trim().length > 0 ? session.userAgent : session.userEmail) ||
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
  const streamRef = useRef<EventSource | null>(null);

  const applySummary = useCallback((summary: RemoteSessionSummary) => {
    const items = buildSessionItems(summary.sessions ?? []);
    setSessions(items);
    setPendingChallenges(summary.challenges ?? []);
    setSelectedSessionId(prev => {
      if (prev && items.some(item => item.id === prev)) {
        return prev;
      }
      return items[0]?.id ?? null;
    });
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

  useEffect(() => {
    if (filteredSessions.length === 0) {
      return;
    }
    if (!selectedSessionId || !filteredSessions.some(item => item.id === selectedSessionId)) {
      setSelectedSessionId(filteredSessions[0].id);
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
            <div className="min-w-0">
              <p className="text-sm font-semibold leading-tight">{item.name}</p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">Last active {lastActiveText}</p>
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
  }, [selectedItem, twoFactorRequired, deviceChallenges, handleCancelChallenge, cancellingChallengeId]);

  const sidebarDescription = twoFactorRequired
    ? 'Two-factor verification is required before new mobile and web clients can connect.'
    : 'Two-factor verification is disabled. Remote clients connect without a 2FA prompt.';

  return (
    <div className="flex h-full flex-col">
      <TwoPaneLayout>
        <ListSidebar<SessionListItem>
          title="Remote Sessions"
          description={sidebarDescription}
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
          renderItem={renderSessionListItem}
          emptyStateTitle="No active sessions"
          emptyStateDescription="Remote devices will appear here after completing 2FA."
          noResultsTitle="No sessions match your search"
          noResultsDescription="Try a different device name or email address."
          headerActions={
            <button
              type="button"
              onClick={() => void refreshSessions()}
              className="rounded-full border border-blue-400/40 p-2 text-blue-100 transition hover:border-blue-300 hover:text-white"
              title="Refresh sessions"
            >
              <RefreshCcw className="h-4 w-4" />
            </button>
          }
        />

        <DetailView<SessionListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={detailActions}
          title={selectedItem?.name ?? 'Session'}
          subtitle={
            selectedItem
              ? `Last active ${formatDateTime(
                  selectedItem.session.lastAccessedAt ?? selectedItem.session.createdAt
                )}`
              : undefined
          }
          emptyStateTitle="Select a session to view details"
          emptyStateDescription="Choose an active session from the sidebar to inspect activity."
        />
      </TwoPaneLayout>
    </div>
  );
}
