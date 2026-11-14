import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, GitPullRequest, Play } from 'lucide-react';
import { p1_systemTools } from '../../../generated/tool-client';
import { Dialog } from '../../Dialog';
import { openExpandableMediaDialog } from '../../shared/ExpandableSecureMedia';
import { SplitDiffPreview } from '../live-stream/SplitDiffPreview';

type Props = {
  employeeId: string;
  teamId?: string;
  path: string;
  onClose(): void;
  embedded?: boolean;
};

async function loadReview({ employeeId, teamId, path }: Pick<Props, 'employeeId' | 'teamId' | 'path'>, commit?: string) {
  const result = await p1_systemTools.system({
    action: 'review_dev_swarm',
    employee_id: employeeId,
    path,
    ...(teamId ? { team_id: teamId } : {}),
    ...(commit ? { commit_sha: commit } : {}),
  }, 'UI: Read dev swarm changes', {
    employeeId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false,
  });
  if (!result.success) throw Error('Could not load dev swarm changes.');
  return result.data && 'swarm_review' in result.data ? result.data.swarm_review : undefined;
}

type Review = NonNullable<Awaited<ReturnType<typeof loadReview>>>;

// Keep lightweight file headers in the document; only mount the expensive diff
// cells near the dialog's scroll viewport. The placeholder matches h-36 exactly.
function VirtualizedFileDiff({ file, local = false }: { file: Review['files'][number]; local?: boolean }) {
  const element = useRef<HTMLDetailsElement>(null);
  const [expanded, setExpanded] = useState(true);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const target = element.current;
    if (!target) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    let root = target.parentElement;
    while (root && !/(auto|scroll)/.test(getComputedStyle(root).overflowY)) root = root.parentElement;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      root, rootMargin: '400px 0px',
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  return <details ref={element} open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer break-all px-3 py-2 text-xs">
      {file.path}{' '}
      <span className="font-mono text-emerald-700">+{file.additions}</span>{' '}
      <span className="font-mono text-rose-700">−{file.deletions}</span>
    </summary>
    {expanded && <div className="px-3 pb-3">
      {file.patch
        ? visible ? <SplitDiffPreview diffText={file.patch} /> : <div className="h-36" />
        : <p className="text-xs text-neutral-600">{local
          ? 'Patch preview unavailable for this file. Review it in the project folder.'
          : 'Open GitHub to see this file.'}</p>}
    </div>}
  </details>;
}

export function DevSwarmReview(props: Props) {
  const { employeeId, teamId, path, onClose, embedded = false } = props;
  const [revision, setRevision] = useState('');
  const [loaded, setLoaded] = useState<{ revision: string; review: Review }>();
  const [error, setError] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLoaded(undefined);
    setError(false);
    setUnavailable(false);
    const refresh = async () => {
      try {
        const review = await loadReview({ employeeId, teamId, path }, revision || undefined);
        if (!current) return;
        setError(false);
        setUnavailable(!review);
        setLoaded(review ? { revision, review } : undefined);
      } catch {
        if (current) setError(true);
      } finally {
        // Schedule after completion so slow GitHub requests never overlap.
        if (current) timer = setTimeout(() => void refresh(), 30_000);
      }
    };
    void refresh();
    return () => { current = false; if (timer) clearTimeout(timer); };
  }, [employeeId, teamId, path, revision]);

  const review = loaded?.review;
  const pending = loaded?.revision !== revision && !error && !unavailable;
  const commits = review?.commits.filter(commit => !revision || commit.sha === revision) ?? [];
  const header = <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="break-words text-base font-semibold text-neutral-950">Changes</h2>
        {review && <a href={review.url} target="_blank" rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-2 text-xs font-semibold">
            <GitPullRequest size={14} /> {review.number ? `GitHub PR #${review.number}` : 'Compare on GitHub'} <ArrowUpRight size={12} />
          </a>}
      </div>;
  const content = <div className="space-y-4 text-neutral-900">
        {embedded ? header : <p className="break-all text-xs text-neutral-600">{path}</p>}
        {unavailable && <p role="status" className="text-sm text-neutral-600">
          No Git comparison is available yet. This project needs a GitHub remote and a dev-swarm branch. Changes will appear automatically after the Git metadata has synchronized.
        </p>}
        {review && <div className="max-w-md">
          <label className="grid min-w-0 flex-1 basis-60 gap-1 text-xs font-semibold">
            Review scope
            <select value={revision} onChange={event => setRevision(event.target.value)}
              className="w-full truncate rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm font-normal">
              <option value="">All changes</option>
              <optgroup label="Commits · newest first">
                {review.commits.map(commit => <option key={commit.sha} value={commit.sha}>
                  {commit.sha.slice(0, 7)} · {commit.title}
                </option>)}
              </optgroup>
            </select>
          </label>
        </div>}
        {pending && <p role="status" className="text-xs text-neutral-600">Loading changes…</p>}
        {error && <div role="alert" className="flex flex-wrap items-center gap-3 text-xs">
          <p>Couldn’t load dev swarm changes. Retrying automatically.</p>
        </div>}
        {review && !pending && !error && <>
          <section aria-label="Local changes" className="space-y-2">
            <h3 className="text-sm font-semibold">Local changes {review.local_changes && <span className="font-normal text-neutral-500">{review.local_changes.files.length}</span>}</h3>
            <p className="text-xs text-neutral-600">Uncommitted changes in this project, including staged, unstaged, and untracked files.</p>
            {!review.local_changes && <p className="text-xs text-neutral-600">Local changes are unavailable on this computer’s current runtime.</p>}
            {review.local_changes && !review.local_changes.files.length && <p className="text-xs text-neutral-600">No local changes.</p>}
            {review.local_changes?.files_limited && <p className="text-xs text-neutral-600">Showing the first {review.local_changes.files.length} local files.</p>}
            <div className="divide-y divide-neutral-200 rounded-lg border border-neutral-200">
              {review.local_changes?.files.map(file => <VirtualizedFileDiff key={file.path} file={file} local />)}
            </div>
          </section>
          {!review.commits.length && <p className="text-sm text-neutral-600">No published changes on dev-swarm since the default branch.</p>}
          <section aria-label="Files changed" className="space-y-2">
            <h3 className="text-sm font-semibold">Published changes <span className="font-normal text-neutral-500">{review.files.length}</span></h3>
            {review.files_limited && <p className="text-xs text-neutral-600">Showing the first {review.files.length} files. Open GitHub to review the rest.</p>}
            <div key={revision} className="divide-y divide-neutral-200 rounded-lg border border-neutral-200">
              {review.files.map(file => <VirtualizedFileDiff key={file.path} file={file} />)}
            </div>
          </section>
          <section aria-label="Commits" className="space-y-2">
            <h3 className="text-sm font-semibold">Commits <span className="font-normal text-neutral-500">{commits.length}</span></h3>
            {commits.map(commit => <article key={commit.sha} className="space-y-2 rounded-lg border border-neutral-200 p-3 text-xs">
              <p className="break-words font-semibold">{commit.title}</p>
              <p className="flex flex-wrap gap-x-2 text-neutral-600">
                <code>{commit.sha.slice(0, 7)}</code>
                {commit.chat_url && <a href={commit.chat_url} target="_blank" rel="noreferrer" className="underline">Open chat</a>}
                {commit.comment_url && <a href={commit.comment_url} target="_blank" rel="noreferrer" className="underline">PR comment</a>}
              </p>
              {commit.proofs.length > 0 && <ul aria-label="Todo proof" className="flex flex-wrap gap-2">
                {commit.proofs.map(proof => <li key={proof.url}>
                  <button type="button" title={proof.title}
                    onClick={() => openExpandableMediaDialog({ src: proof.url, kind: proof.kind, title: proof.title })}
                    className="flex max-w-56 items-center gap-2 rounded-md border border-neutral-200 bg-neutral-50 p-1.5 text-left hover:bg-neutral-100">
                    {proof.kind === 'image'
                      ? <img src={proof.url} alt="" referrerPolicy="no-referrer" loading="lazy"
                          className="h-9 w-14 shrink-0 rounded object-cover" />
                      : <span className="flex h-9 w-14 shrink-0 items-center justify-center rounded bg-neutral-200"><Play size={14} /></span>}
                    <span className="truncate pr-1">{proof.title}</span>
                  </button>
                </li>)}
              </ul>}
            </article>)}
          </section>
        </>}
      </div>;
  return embedded ? content : <Dialog isOpen onClose={onClose} title="Status" showHeaderIcon={false} maxWidth="3xl"
    headerContent={<div className="border-b border-neutral-200 px-4 py-3 pr-12">{header}</div>}>{content}</Dialog>;
}
