// Project page Credentials tab: the team-shared credentials developers need and
// which enrolled computer shares each one. Metadata only (service, account,
// source computer, counts, times); values never reach this page.
// Backend: services/devices/team-credential-inventory.ts.
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { p1_systemTools } from '../../../generated/tool-client';

type Share = { website: string; username: string; description?: string; category: 'github' | 'deploy' | 'device' | 'account' };
type Computer = { device_id: string; name?: string; local: boolean; state: 'available' | 'unavailable'; shares: Share[]; message?: string };
type Count = { files: number; newest?: string };
type Inventory = {
  team_id: string | null;
  this_device_id: string;
  computers: Computer[];
  github: { service: string; username: string; shared_by: string[]; legacy_key_file: { present: boolean; modified?: string } };
  deploy: { shared_by: string[]; source_store: Count; team_store: Count };
  folders: ({ name: string; role: string; enabled: boolean } & Partial<Count>)[];
};

type Props = {
  employeeId: string;
  deviceId?: string;
  teamId?: string;
  path: string;
  onStartProjectChat?(path: string, message: string): Promise<void>;
};

const small = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border border-[var(--aglit-color-border)] px-3 text-xs font-medium hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const when = (iso?: string) => iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const dot = (ok: boolean | null) => <span aria-hidden="true" className={`mr-1.5 inline-block h-2 w-2 shrink-0 rounded-full align-middle ${ok === true ? 'bg-[var(--aglit-color-success)]' : ok === false ? 'bg-[var(--aglit-color-danger)]' : 'bg-[var(--aglit-color-border)]'}`} />;
const categories: { id: Share['category']; title: string; what: string }[] = [
  { id: 'github', title: 'GitHub', what: 'Team Git access (website github, username git). Each computer uses its own SSH config or credential helper; shared keys are not copied into Pipelines any more.' },
  { id: 'deploy', title: 'Deploy credentials', what: 'Deploy store secrets (aglit-deploy), shared in parts with an index.' },
  { id: 'device', title: 'Device credentials', what: 'Device defaults: sign-in, phone passcode, Windows PIN, Chrome Remote Desktop.' },
  { id: 'account', title: 'Provider and other accounts', what: 'Accounts a computer shares with the team, such as model providers.' },
];

const shareBrief = (computer: string) => [
  `Share the credentials teammates need for local development from this computer (${computer}) through the existing p1_passwords sharing flow.`,
  'First list what this computer already shares (p1_passwords action list) and what is missing on the project page Credentials tab.',
  'Use share_file with credential_source private_file for a configured local account, or share_keychain for one existing Keychain item. Never pass or print a secret value; the owner approves each share natively.',
  'Do not copy private keys between computers: Git access stays with each computer’s own SSH config or credential helper (docs/development/git-onboarding.md).',
  'Report which services and accounts are now shared, by name only.',
].join('\n');

export function TeamCredentials({ employeeId, deviceId, teamId, path, onStartProjectChat }: Props) {
  const [inventory, setInventory] = useState<Inventory>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let current = true;
    setLoading(true);
    void p1_systemTools.system({ action: 'inspect_team_credentials', employee_id: employeeId, path, ...(teamId ? { team_id: teamId } : {}) } as unknown as Parameters<typeof p1_systemTools.system>[0],
      'List team credential metadata', { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false })
      .then(reply => {
        if (!current) return;
        if (!reply.success) {
          const message = reply.error ? String(reply.error) : '';
          throw Error(/Invalid arguments for p1_system action/.test(message) ? 'Update Aglit on the project computer to see team credentials here.'
            : message ? message.replace(/^.*?Error:\s*/, '').slice(0, 400) : 'The project computer did not answer.');
        }
        setInventory((reply.data as { team_credentials?: Inventory } | undefined)?.team_credentials);
        setError('');
      })
      .catch(failure => { if (current) setError(failure instanceof Error ? failure.message : 'Couldn’t read team credentials.'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [employeeId, deviceId, teamId, path, refresh]);

  if (!inventory) return error ? <p role="alert" className="py-4 text-sm text-[var(--aglit-color-danger)]">Credentials unavailable: {error}</p>
    : <div aria-hidden="true" className="my-4 h-64 animate-pulse rounded-lg bg-[var(--aglit-color-raised)]" />;

  const label = (id: string) => {
    const computer = inventory.computers.find(value => value.device_id === id);
    return computer?.local ? `${computer.name ?? 'This computer'} (this one)` : computer?.name ?? id.slice(0, 8);
  };
  const local = inventory.computers.find(computer => computer.local);
  const share = async () => {
    if (!onStartProjectChat) return;
    setNotice('');
    try { await onStartProjectChat(path, shareBrief(label(inventory.this_device_id))); }
    catch (failure) { setNotice(failure instanceof Error ? failure.message : 'Couldn’t start the chat.'); }
  };

  return <div className="space-y-4 py-4 text-xs">
    <section className="space-y-2 rounded-lg border border-[var(--aglit-color-border)] p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-base font-semibold">Team credentials</h2>
          <p className="max-w-2xl text-sm text-[var(--aglit-color-secondary)]">
            What each enrolled computer shares with the team for development and deploys. Values stay on the computer that shares them; this page shows names, sources and times only.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {onStartProjectChat && local?.state === 'available' && <button type="button" className={small} onClick={() => void share()}>Share from this computer</button>}
          <button type="button" className={small} disabled={loading} onClick={() => setRefresh(value => value + 1)}
            title="Asks every enrolled computer again what it shares"><RefreshCw size={13} aria-hidden="true" className={loading ? 'animate-spin' : ''} />{loading ? 'Refreshing…' : 'Refresh'}</button>
        </div>
      </div>
      {notice && <p role="status">{notice}</p>}
      {!inventory.team_id && <p className="text-[var(--aglit-color-danger)]">This computer is not in an enrolled team, so nothing is shared with it. {local?.message}</p>}
    </section>

    <section aria-label="Shared credentials" className="space-y-2">
      {categories.map(category => {
        const rows = inventory.computers.flatMap(computer => computer.shares.filter(share => share.category === category.id).map(share => ({ ...share, computer })));
        return <div key={category.id} className="rounded-lg border border-[var(--aglit-color-border)] p-3">
          <p className="text-sm font-semibold">{dot(rows.length > 0 ? true : category.id === 'github' || category.id === 'deploy' ? false : null)}{category.title}</p>
          <p className="mt-0.5 text-[var(--aglit-color-secondary)]">{category.what}</p>
          {rows.length ? <ul className="mt-2 space-y-1">{rows.map(row => <li key={`${row.computer.device_id}:${row.website}:${row.username}`} className="flex flex-wrap gap-x-2 break-all">
            <span className="font-mono">{row.website}{row.username ? ` · ${row.username}` : ''}</span>
            <span className="text-[var(--aglit-color-secondary)]">from {label(row.computer.device_id)}{row.description ? ` · ${row.description}` : ''}</span>
          </li>)}</ul> : <p className="mt-2">No computer shares one.</p>}
          {category.id === 'github' && inventory.github.legacy_key_file.present && <p className="mt-2 text-[var(--aglit-color-secondary)]">
            This computer still has a copied team key from {when(inventory.github.legacy_key_file.modified)} (~/.aglit-ai/pipelines/repository-access). It is no longer used or refreshed.</p>}
          {category.id === 'deploy' && <p className="mt-2 text-[var(--aglit-color-secondary)]">
            On this computer: {inventory.deploy.source_store.files} secret(s) in its own deploy store, {inventory.deploy.team_store.files} in the team deploy store{inventory.deploy.team_store.newest ? ` (updated ${when(inventory.deploy.team_store.newest)})` : ''}.</p>}
        </div>;
      })}
    </section>

    <section aria-label="Computers" className="rounded-lg border border-[var(--aglit-color-border)] p-3">
      <p className="text-sm font-semibold">Computers</p>
      <ul className="mt-2 divide-y divide-[var(--aglit-color-border)]">
        {inventory.computers.map(computer => <li key={computer.device_id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
          <span className="min-w-0 flex-1">{dot(computer.state === 'available')}<span className="font-medium">{label(computer.device_id)}</span>
            <span className="ml-2 font-mono text-[11px] text-[var(--aglit-color-secondary)]">{computer.device_id.slice(0, 16)}</span></span>
          <span className="text-[var(--aglit-color-secondary)]">{computer.state === 'available' ? `${computer.shares.length} shared` : `Unavailable${computer.message ? `: ${computer.message}` : ''}`}</span>
        </li>)}
      </ul>
    </section>

    <section aria-label="Credential folders" className="rounded-lg border border-[var(--aglit-color-border)] p-3">
      <p className="text-sm font-semibold">Synced credential folders</p>
      <p className="mt-0.5 text-[var(--aglit-color-secondary)]">
        Project folders marked <span className="font-mono">"kind": "credentials"</span> in .aglit-config. They sync like any project but stay out of project pickers. Deploy tooling reads its bundles from them.
      </p>
      {inventory.folders.length ? <ul className="mt-2 space-y-1">{inventory.folders.map(folder => <li key={folder.name} className="flex flex-wrap gap-x-2">
        <span className="font-medium">{folder.name}</span>
        <span className="text-[var(--aglit-color-secondary)]">{folder.role === 'share' ? 'source on this computer' : 'followed'}{folder.enabled ? '' : ' · sync off'}
          {folder.files !== undefined ? ` · ${folder.files} file(s)` : ''}{folder.newest ? ` · updated ${when(folder.newest)}` : ''}</span>
      </li>)}</ul> : <p className="mt-2">None on this computer.</p>}
    </section>
  </div>;
}
