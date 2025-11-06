import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  RemoteClientSession,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
} from '@aglit-ai/types';
import { RefreshCcw, Smartphone } from 'lucide-react';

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

const SessionOverviewTab: React.FC<SessionOverviewTabProps> = ({
  item,
  formatDateTime,
  twoFactorRequired,
  challenges,
  onCancelChallenge,
  cancellingChallengeId,
}) => {
  const session = item.session;
  const activityRows = [
    { label: 'Device name', value: session.deviceLabel || 'Unnamed device' },
    { label: 'User email', value: session.userEmail || '—' },
    {
      label: 'Last accessed',
      value: formatDateTime(session.lastAccessedAt || session.createdAt),
    },
    { label: 'Session created', value: formatDateTime(session.createdAt) },
    { label: 'Session ID', value: session.sessionId },
    { label: 'Status', value: session.status === 'active' ? 'Active' : session.status },
  ];

  const securityRows = [
    { label: 'Two-factor required', value: twoFactorRequired ? 'Yes' : 'No' },
    {
      label: 'Current IP',
      value: session.ipAddress && session.ipAddress.trim().length > 0 ? session.ipAddress : '—',
    },
    {
      label: 'User agent',
      value:
        session.userAgentSummary ??
        (session.userAgent && session.userAgent.trim().length > 0 ? session.userAgent : '—'),
    },
  ];

  const deviceChallenges = challenges.filter(
    challenge => challenge.deviceFingerprint === session.deviceFingerprint
  );

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard title="Session activity">
        <div className="grid gap-4 sm:grid-cols-2">
          {activityRows.map(row => (
            <InfoRow key={row.label} label={row.label} value={row.value} />
          ))}
        </div>
      </DetailSectionCard>

      <DetailSectionCard title="Security" description="Session security posture and client details.">
        <div className="grid gap-4 sm:grid-cols-2">
          {securityRows.map(row => (
            <InfoRow key={row.label} label={row.label} value={row.value} />
          ))}
        </div>
        {twoFactorRequired ? (
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            New sessions require a one-time 2FA code before they can access the API.
          </p>
        ) : (
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Two-factor verification is disabled. Remote devices connect without prompting for a code.
          </p>
        )}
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
    (item: SessionListItem, isSelected: boolean, onClick: () => void) => (
      <button
        type="button"
        onClick={onClick}
        className={`w-full rounded-2xl border px-4 py-3 text-left transition ${
          isSelected
            ? 'border-blue-400/60 bg-blue-500/15 text-blue-100'
            : 'border-transparent bg-transparent text-blue-100/80 hover:border-blue-400/30 hover:bg-blue-500/10'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Smartphone className="h-4 w-4 text-blue-300" />
              <span>{item.name}</span>
            </div>
            <p className="mt-1 text-[11px] uppercase tracking-[0.2em] text-blue-200/60">
              Last active {formatDateTime(item.session.lastAccessedAt ?? item.session.createdAt)}
            </p>
            {item.session.userAgentSummary ? (
              <p className="mt-1 text-xs text-blue-200/70">{item.session.userAgentSummary}</p>
            ) : null}
          </div>
        </div>
      </button>
    ),
    []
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
