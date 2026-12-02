import { useEffect, useState } from 'react';
import { buildEmployeeChatPath } from '@aglit-ai/types';
import { p1_systemTools } from '../../../generated/tool-client';
import { buildAppChatUrl, navigateWithinApp } from '../../../utils/appNavigation';

type Props = { employeeId: string; deviceId?: string; projectId: string };
type Incident = {
  id: string; employeeId: string | null; sessionId: string | null; taskId: string | null;
  model: string | null; severity: 'high' | 'low'; summary: string; recordedAt: number;
  source?: 'chat' | 'pipeline' | 'custom';
  deviceId?: string | null;
};
const modelGroup = (incident: Incident) => incident.model ?? (incident.source === 'pipeline' ? 'Pipelines' : 'Unspecified model');
const control = 'min-h-11 rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-3 text-sm';

export function ProjectIncidents({ employeeId, deviceId, projectId }: Props) {
  const [state, setState] = useState<{ incidents: Incident[] } | { error: string }>();
  const [revision, setRevision] = useState(0);
  const [model, setModel] = useState('');
  const [severity, setSeverity] = useState('');
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const result = await p1_systemTools.system({ action: 'list_project_incidents', employee_id: employeeId, project_id: projectId },
          'Read project incidents', { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false });
        const data = result.data as { incidents?: Incident[] } | undefined;
        if (!result.success || !Array.isArray(data?.incidents)) throw Error(result.error || 'The project computer did not return incidents.');
        if (active) setState({ incidents: data.incidents });
      } catch (error) {
        if (active) setState({ error: error instanceof Error ? error.message : 'Could not load project incidents.' });
      }
    };
    void load();
    return () => { active = false; };
  }, [employeeId, deviceId, projectId, revision]);

  const incidents = state && 'incidents' in state ? state.incidents : [];
  const models = [...new Set(incidents.map(modelGroup))].sort();
  const selectedModel = models.includes(model) ? model : '';
  const visible = incidents.filter(incident => (!selectedModel || modelGroup(incident) === selectedModel) && (!severity || incident.severity === severity));
  const groups = new Map<string, Incident[]>();
  for (const incident of visible) {
    const modelName = modelGroup(incident);
    const group = groups.get(modelName);
    if (group) group.push(incident);
    else groups.set(modelName, [incident]);
  }
  return <section className="space-y-4 py-4" aria-label="Project incidents">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="font-semibold">Incidents</h2>
        <p className="text-sm text-[var(--aglit-color-secondary)]">Up to 200 recent incidents recorded for this project on the selected computer.</p>
      </div>
      <button type="button" className={control} disabled={!state} onClick={() => { setState(undefined); setRevision(value => value + 1); }}>Refresh</button>
    </div>
    {!state ? <p role="status">Loading incidents…</p> : 'error' in state ? <p role="alert">{state.error}</p> : !incidents.length ?
      <p className="text-sm text-[var(--aglit-color-secondary)]">No incidents recorded yet.</p> : <>
        <div className="flex flex-wrap gap-2">
          <select className={`${control} max-w-full`} aria-label="Filter by model" value={selectedModel} onChange={event => setModel(event.target.value)}>
            <option value="">All models</option>
            {models.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
          <select className={control} aria-label="Filter by severity" value={severity} onChange={event => setSeverity(event.target.value)}>
            <option value="">All severities</option><option value="high">High severity</option><option value="low">Low severity</option>
          </select>
        </div>
        {!visible.length && <p role="status" className="text-sm">No incidents match these filters.</p>}
        {models.filter(value => groups.has(value)).map(value => <section key={value} aria-label={`Incidents for ${value}`} className="space-y-2">
          <h3 className="break-all text-sm font-semibold">{value}</h3>
          <ul className="divide-y divide-[var(--aglit-color-border)] rounded-lg border border-[var(--aglit-color-border)]">
          {groups.get(value)?.map(incident => {
            const chatDevice = incident.deviceId ?? deviceId;
            const chatUrl = incident.employeeId && incident.sessionId
              ? chatDevice ? buildEmployeeChatPath(incident.employeeId, { sessionId: incident.sessionId, deviceId: chatDevice })
                : buildAppChatUrl(incident.employeeId, incident.sessionId)
              : undefined;
            const date = new Date(incident.recordedAt);
            return <li key={`${incident.employeeId}:${incident.sessionId}:${incident.id}`} className="min-w-0 space-y-2 p-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--aglit-color-secondary)]">
                <span className={incident.severity === 'high' ? 'font-semibold text-[var(--aglit-color-danger)]' : 'font-semibold'}>{incident.severity === 'high' ? 'High severity' : 'Low severity'}</span>
                <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>
              </div>
              <p className="whitespace-pre-wrap break-words text-sm">{incident.summary}</p>
              {(chatUrl || incident.taskId) && <div className="flex flex-wrap items-center gap-x-3 text-xs">
                {chatUrl && <a className="inline-flex min-h-11 items-center underline" href={chatUrl} onClick={event => {
                  if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && navigateWithinApp(chatUrl)) event.preventDefault();
                }}>Open {incident.taskId ? 'task chat' : 'chat'}</a>}
                {incident.taskId && <span className="break-all text-[var(--aglit-color-secondary)]">Task {incident.taskId}</span>}
              </div>}
            </li>;
          })}
          </ul>
        </section>)}
      </>}
  </section>;
}
