import { useEffect, useState } from 'react';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import { isLocalDevHostname, isProductionAppHostname } from '@aglit-ai/types';
import { resolvePublicAccountOrigin } from '../../config/publicAccountOrigin';

const client = createDesktopPublicApiClient();
type Team = components['schemas']['TeamManagementTeam'];

export function TeamApprovalRecovery({ account, teamId, onDeleted }: {
  account: string; teamId?: string; onDeleted(): void;
}) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [selected, setSelected] = useState<Team>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hostname = new URL(resolvePublicAccountOrigin(window.location.origin)).hostname;
  const cli = ['staging.aglit.ai', 'console.staging.aglit.ai'].includes(hostname) ? 'aglit-staging'
    : isLocalDevHostname(hostname) || ['dev.aglit.ai', 'console.dev.aglit.ai'].includes(hostname) ? 'aglit-dev'
    : isProductionAppHostname(hostname) ? 'aglit' : undefined;
  useEffect(() => {
    const controller = new AbortController();
    setTeams([]); setSelected(undefined); setError('');
    void client.invoke('/team/access', {}, { signal: controller.signal }).then(snapshot => {
      if (!controller.signal.aborted) setTeams(('teams' in snapshot ? snapshot.teams : []).filter(team => team.canManageDevices &&
        (!teamId || team.teamId === teamId)));
    }).catch(() => { if (!controller.signal.aborted) setError('Could not load teams for recovery.'); });
    return () => controller.abort();
  }, [account, teamId]);

  const retire = async (team: Team) => {
    setBusy(true); setError('');
    try {
      await client.invoke('/team/retire', {teamId: team.teamId, expectedRevision: team.revision});
      onDeleted();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Team deletion failed.');
    } finally { setBusy(false); }
  };
  return <section className="space-y-2 text-sm">
    <p>{cli ? <>On a new computer, run <code>{cli} init</code>.</>
      : 'Register a new computer using the CLI for this environment.'} Then sign in on your own device and open Teams in the web or mobile app to create a team.</p>
    {selected ? <>
      <p>Delete <strong>{selected.teamName}</strong> and end access for everyone? Returning computers will offer to erase their local Drive, keys and sessions.</p>
      <button type="button" disabled={busy} onClick={() => void retire(selected)}>Confirm deletion</button>
      <button className="ml-4" type="button" disabled={busy} onClick={() => setSelected(undefined)}>Cancel deletion</button>
    </> : teams.map(team => <button key={team.teamId} className="block underline" type="button"
      onClick={() => setSelected(team)}>Delete {team.teamName}</button>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
