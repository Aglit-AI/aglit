import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { p1_systemTools } from '../../../generated/tool-client';
import { openExternalUrl } from '../../../utils/externalLinks';

type Props = { employeeId: string; deviceId?: string; teamId?: string; projectId: string };
type RefreshStatus = { running: boolean; last_success_at: string | null; failed: boolean };
type Dashboard = { id: string; url: string | null; refresh: RefreshStatus };
type State = { revision: string; dashboards: Dashboard[] } | { error: string };

function openableUrl(value: string | null): URL | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch {
    return;
  }
}

export function ProjectDashboard({ employeeId, deviceId, teamId, projectId }: Props) {
  const [state, setState] = useState<State>();
  const [reload, setReload] = useState(0);
  const inFlight = useRef(new Set<string>());
  const [pending, setPending] = useState<string[]>([]);
  const [refreshErrors, setRefreshErrors] = useState<Record<string, string>>({});
  const serverRunning = state && 'dashboards' in state && state.dashboards.some(dashboard => dashboard.refresh.running);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const result = await p1_systemTools.system({
          action: 'read_project_dashboards', employee_id: employeeId, project_id: projectId,
          ...(teamId ? { team_id: teamId } : {}),
        }, 'Read project dashboards', { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false });
        const data = result.data;
        if (!result.success || !data || !('dashboards' in data) || data.action !== 'read_project_dashboards') {
          throw Error(result.error || 'Couldn’t load dashboards from the project source computer.');
        }
        if (active) setState({ revision: data.revision, dashboards: data.dashboards });
      } catch (error) {
        if (active) setState({ error: error instanceof Error ? error.message : 'Couldn’t load project dashboards.' });
      }
    };
    void load();
    return () => { active = false; };
  }, [employeeId, deviceId, teamId, projectId, reload]);
  useEffect(() => {
    if (!serverRunning) return;
    const timer = window.setTimeout(() => setReload(value => value + 1), 2000);
    return () => window.clearTimeout(timer);
  }, [serverRunning, reload]);
  const refreshDashboard = async (dashboard: Dashboard, revision: string) => {
    if (dashboard.refresh.running || inFlight.current.has(dashboard.id)) return;
    inFlight.current.add(dashboard.id);
    setPending(value => [...value, dashboard.id]);
    setRefreshErrors(value => ({ ...value, [dashboard.id]: '' }));
    try {
      const result = await p1_systemTools.system({
        action: 'refresh_project_dashboard', employee_id: employeeId, project_id: projectId,
        dashboard_id: dashboard.id, revision, ...(teamId ? { team_id: teamId } : {}),
      }, 'Refresh project dashboard', { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false });
      const data = result.data;
      if (!result.success || !data || !('refresh' in data) || data.action !== 'refresh_project_dashboard') {
        throw Error(result.error || 'Couldn’t refresh this dashboard.');
      }
      setState(current => current && 'revision' in current && current.revision === revision ? {
        ...current, dashboards: current.dashboards.map(entry => entry.id === dashboard.id ? { ...entry, refresh: data.refresh } : entry),
      } : current);
    } catch (error) {
      setRefreshErrors(value => ({ ...value, [dashboard.id]: error instanceof Error ? error.message : 'Couldn’t refresh this dashboard.' }));
    } finally {
      inFlight.current.delete(dashboard.id);
      setPending(value => value.filter(id => id !== dashboard.id));
    }
  };

  return <section className="space-y-4 py-4" aria-label="Project dashboards">
    {!state ? <p role="status">Loading dashboards…</p> : 'error' in state ? <div className="space-y-2">
      <p role="alert">{state.error}</p>
      <button type="button" className="min-h-11 rounded-lg border border-[var(--aglit-color-border)] px-3 text-sm"
        onClick={() => { setState(undefined); setReload(value => value + 1); }}>Try again</button>
    </div> : !state.dashboards.length ? <p className="text-sm text-[var(--aglit-color-secondary)]">
      No dashboards are configured. Add <code>.aglit/dashboards.json</code> to a project commit.
    </p> : <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-[var(--aglit-color-secondary)]">Dashboards open separately. Your project stays open here.</p>
        <button type="button" className="min-h-11 px-3 text-sm" onClick={() => {
          setRefreshErrors({});
          setReload(value => value + 1);
        }}>Reload dashboards</button>
      </div>
      <ul className="space-y-2" aria-label="Configured dashboards">
        {state.dashboards.map(dashboard => {
          const url = openableUrl(dashboard.url);
          const running = pending.includes(dashboard.id) || dashboard.refresh.running;
          const lastSuccess = dashboard.refresh.last_success_at;
          return <li key={dashboard.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--aglit-color-border)] p-3">
            <div className="min-w-0 break-words">
              <h3 className="font-medium">{dashboard.id}</h3>
              <p className="text-sm text-[var(--aglit-color-secondary)]">{url ? url.host : 'Set the project webBase to open this route.'}</p>
              <p className="text-sm text-[var(--aglit-color-secondary)]" role="status">
                {running ? 'Refreshing… ' : ''}{lastSuccess
                  ? <>Last successful refresh: <time dateTime={lastSuccess}>{new Date(lastSuccess).toLocaleString()}</time></>
                  : 'No successful refresh yet.'}
              </p>
              {!running && (refreshErrors[dashboard.id] || dashboard.refresh.failed) && <p className="text-sm" role="alert">
                {refreshErrors[dashboard.id] || 'Refresh failed. Check the project’s model connection and try again.'}
              </p>}
            </div>
            <div className="flex flex-wrap gap-2">
            {url && <a href={url.href} target="_blank" rel="noopener noreferrer" aria-label={`Open dashboard ${dashboard.id} separately`}
              onClick={event => { if (openExternalUrl(url.href)) event.preventDefault(); }}
              className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-[var(--aglit-color-border)] px-3 text-sm hover:bg-[var(--aglit-color-raised)]">
              Open dashboard <ExternalLink size={15} aria-hidden="true" />
            </a>}
              <button type="button" disabled={running} aria-label={`Refresh dashboard ${dashboard.id}`}
                className="min-h-11 rounded-lg border border-[var(--aglit-color-border)] px-3 text-sm disabled:opacity-50"
                onClick={() => { void refreshDashboard(dashboard, state.revision); }}>Refresh</button>
            </div>
          </li>;
        })}
      </ul>
    </>}
  </section>;
}
