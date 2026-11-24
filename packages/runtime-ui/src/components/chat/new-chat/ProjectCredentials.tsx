// Project page Setup tab, Credentials section: the files in the credentials folders synced on the
// project computer (deploy tooling reads them in place). Names and times only;
// file contents never reach this page.
// Backend: services/devices/credential-folder-files.ts.
import { useEffect, useState } from 'react';
import { FileKey, RefreshCw } from 'lucide-react';
import { p1_systemTools } from '../../../generated/tool-client';

type Folder = { name: string; role: string; enabled: boolean; available: boolean; files: { path: string; modified: string }[]; truncated: boolean };

type Props = { employeeId: string; deviceId?: string; teamId?: string; path: string };

const small = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border border-[var(--aglit-color-border)] px-3 text-xs font-medium hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function ProjectCredentials({ employeeId, deviceId, teamId, path }: Props) {
  const [folders, setFolders] = useState<Folder[]>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let current = true;
    setLoading(true);
    void p1_systemTools.system({ action: 'list_credential_files', employee_id: employeeId, path, ...(teamId ? { team_id: teamId } : {}) } as unknown as Parameters<typeof p1_systemTools.system>[0],
      'List credential files', { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false })
      .then(reply => {
        if (!current) return;
        if (!reply.success) {
          const message = reply.error ? String(reply.error) : '';
          throw Error(/Invalid arguments for p1_system action/.test(message) ? 'Update Aglit on the project computer to see its credentials here.'
            : message ? message.replace(/^.*?Error:\s*/, '').slice(0, 400) : 'The project computer did not answer.');
        }
        setFolders((reply.data as { credential_files?: { folders: Folder[] } } | undefined)?.credential_files?.folders ?? []);
        setError('');
      })
      .catch(failure => { if (current) setError(failure instanceof Error ? failure.message : 'Couldn’t list credentials.'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [employeeId, deviceId, teamId, path, refresh]);

  const heading = <h2 className="text-base font-semibold">Credentials</h2>;
  if (!folders) return <section aria-label="Credentials" className="space-y-2 pt-2 text-xs">{heading}{error
    ? <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">Credentials unavailable: {error}</p>
    : <div aria-hidden="true" className="h-24 animate-pulse rounded-lg bg-[var(--aglit-color-raised)]" />}</section>;

  return <section aria-label="Credentials" className="space-y-3 pt-2 text-xs">
    <div className="flex flex-wrap items-start gap-3">
      <div className="min-w-0 flex-1 space-y-1">
        {heading}
        <p className="text-sm text-[var(--aglit-color-secondary)]">
          Credential files synced to this computer. Deploy commands read them in place. Only names and times are shown here.
        </p>
      </div>
      <button type="button" className={small} disabled={loading} onClick={() => setRefresh(value => value + 1)}>
        <RefreshCw size={13} aria-hidden="true" className={loading ? 'animate-spin' : ''} />{loading ? 'Refreshing…' : 'Refresh'}
      </button>
    </div>
    {error && <p role="alert" className="text-[var(--aglit-color-danger)]">{error}</p>}
    {!folders.length && <p className="rounded-lg border border-[var(--aglit-color-border)] p-3">
      No credentials folder is synced to this computer. A synced folder whose .aglit-config says <span className="font-mono">{'{"project":{"kind":"credentials"}}'}</span> shows up here.
    </p>}
    {folders.map(folder => <section key={folder.name + folder.role} aria-label={folder.name} className="rounded-lg border border-[var(--aglit-color-border)]">
      <div className="flex flex-wrap items-baseline gap-x-2 border-b border-[var(--aglit-color-border)] px-3 py-2">
        <h2 className="text-sm font-semibold">{folder.name}</h2>
        <span className="text-[var(--aglit-color-secondary)]">
          {folder.role === 'share' ? 'Shared from this computer' : 'Synced from another computer'}{folder.enabled ? '' : ' · sync off'}
          {folder.available ? ` · ${folder.files.length}${folder.truncated ? '+' : ''} file${folder.files.length === 1 ? '' : 's'}` : ''}
        </span>
      </div>
      {!folder.available ? <p className="px-3 py-2 text-[var(--aglit-color-secondary)]">Not readable on this computer yet. Open the folder once to mount it.</p>
        : !folder.files.length ? <p className="px-3 py-2 text-[var(--aglit-color-secondary)]">Empty.</p>
          : <ul className="divide-y divide-[var(--aglit-color-border)]">
            {folder.files.map(file => <li key={file.path} className="flex items-center gap-2 px-3 py-2">
              <FileKey size={14} aria-hidden="true" className="shrink-0 text-[var(--aglit-color-secondary)]" />
              <span className="min-w-0 flex-1 break-all font-mono">{file.path}</span>
              <span className="shrink-0 text-[var(--aglit-color-secondary)]">{when(file.modified)}</span>
            </li>)}
          </ul>}
    </section>)}
  </section>;
}
