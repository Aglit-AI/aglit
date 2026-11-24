import { useEffect, useState } from 'react';
import type { P1EmployeeFleetHealthOutput } from '@aglit-ai/types';
import { executeTool } from '../../hooks/useToolsAPI';
import { useAgentSettingsDeviceId } from './agent-settings-action';

type Device = P1EmployeeFleetHealthOutput['devices'][number];
const issueLabels: Record<Device['issues'][number], string> = {
  offline: 'Offline', unavailable: 'Health unavailable', low_disk: 'Low disk',
  stale_lease: 'Stale controller lease', stuck_step: 'Stuck step', version_behind: 'Behind fleet profile version',
};
const profileLabels = { production: 'Production', staging: 'Staging', dev: 'Dev' };

function formatTime(value?: string) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Unknown';
}

function FleetDeviceDetails({ device }: { device: Device }) {
  const pipeline = device.staging_pipelines;
  const version = [device.profile && profileLabels[device.profile], device.version].filter(Boolean).join(' · ');
  return <details className="min-w-0 rounded-xl border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900">
    <summary className="min-h-11 cursor-pointer break-words px-3 py-3 text-sm focus-visible:outline focus-visible:outline-2">
      <span className="font-semibold">{device.name}</span>
      <span className="ml-2 capitalize text-neutral-600 dark:text-neutral-400">{device.availability}</span>
      {device.issues.filter(issue => issue !== device.availability).map(issue =>
        <span key={issue} className="ml-2 font-medium text-amber-800 dark:text-amber-300">{issueLabels[issue]}</span>)}
    </summary>
    <div className="min-w-0 space-y-3 break-words px-3 pb-3 text-sm [overflow-wrap:anywhere]">
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <div><dt className="font-medium">App profile and version</dt><dd>{version || 'Unknown'}</dd></div>
        <div><dt className="font-medium">Last heartbeat</dt><dd>{formatTime(device.last_heartbeat)}</dd></div>
        <div><dt className="font-medium">Anywhere Access</dt><dd className="capitalize">{device.anywhere_access ?? 'unknown'}</dd></div>
        <div><dt className="font-medium">Controller lease</dt><dd className="capitalize">{device.controller_lease ?? 'unknown'}</dd></div>
        <div><dt className="font-medium">Free disk</dt><dd>{device.free_disk_bytes === undefined ? 'Unknown' : `${(device.free_disk_bytes / 1e9).toFixed(1)} GB`}</dd></div>
        <div><dt className="font-medium">Last error</dt><dd>{device.last_error ?? 'Not reported'}</dd></div>
      </dl>
      {pipeline && <div className="space-y-2 border-t border-neutral-200 pt-3 dark:border-neutral-700">
        <h4 className="font-semibold">Staging pipelines</h4>
        {pipeline.catalogStatus !== 'available' ? <p>Catalog {pipeline.catalogStatus}.</p> : <>
          <p>{pipeline.repositories.length} repositories · {pipeline.pipelines.length} pipelines · {pipeline.steps.length} active or waiting steps</p>
          {pipeline.incomplete && <p>Some run receipts could not be included.</p>}
          <ul className="space-y-1">
            {pipeline.repositories.map(repo => <li key={repo.id}>{repo.id}{repo.branch ? ` · ${repo.branch}` : ''}{repo.hasError ? ' · Error' : ''}</li>)}
            {pipeline.pipelines.map(item => <li key={item.id}>{item.name ?? item.id}{item.status ? ` · ${item.status}` : ''}{item.waitReason ? ` — ${item.waitReason}` : ''}{item.hasError ? ' · Error' : ''}</li>)}
          </ul>
          {pipeline.steps.length > 0 && <ul aria-label="Running and waiting steps" className="space-y-1 border-t border-neutral-200 pt-2 dark:border-neutral-700">
            {pipeline.steps.map(step => <li key={`${step.pipelineId}/${step.runId}/${step.stepId}`}>
              {step.stepId} · {step.status === 'pending' ? 'Waiting' : step.status}{step.waitReason ? ` — ${step.waitReason}` : ''}
            </li>)}
          </ul>}
        </>}
      </div>}
    </div>
  </details>;
}

export function FleetHealthSettings() {
  const deviceId = useAgentSettingsDeviceId();
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<{ snapshot?: P1EmployeeFleetHealthOutput; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    void executeTool({ toolName: 'p1_employee', deviceId, args: { action: 'fleet_health' },
      persistExecution: false, signal: controller.signal, x_aglit_ai_tool_reason: 'Read team device health' }).then(reply => {
      if (controller.signal.aborted) return;
      const snapshot = reply.data as P1EmployeeFleetHealthOutput | undefined;
      if (!reply.success || reply.isError || snapshot?.action !== 'fleet_health' || !Array.isArray(snapshot.devices))
        throw Error('Fleet health is unavailable from this computer. It may need a runtime update.');
      setResult({ snapshot });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ error: 'Fleet health is unavailable from this computer. It may need a runtime update.' });
    });
    return () => controller.abort();
  }, [deviceId, request]);
  const snapshot = result?.snapshot;
  return <section aria-labelledby="fleet-health-heading" className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="fleet-health-heading" className="text-base font-semibold">Fleet health</h3>
      <button type="button" onClick={() => setRequest(value => value + 1)} disabled={!result}
        className="min-h-11 rounded-lg border border-neutral-300 px-3 text-sm disabled:opacity-50 dark:border-neutral-700">Refresh</button>
    </div>
    <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">
      {!result ? 'Checking enrolled devices…' : result.error ?? (snapshot?.partial ? 'Some devices or health details are unavailable.' : `Checked ${formatTime(snapshot?.observed_at)}`)}
    </p>
    {snapshot?.devices.length === 0 && <p className="text-sm">No devices reported health.</p>}
    {snapshot?.devices.map(device => <FleetDeviceDetails key={device.device_id} device={device} />)}
  </section>;
}
