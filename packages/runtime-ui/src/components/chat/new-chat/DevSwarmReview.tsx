import { createProjectReadCache, projectReadScope, useProjectReadScope } from './project-read-cache';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, GitPullRequest, Play } from 'lucide-react';
import { MarkdownRenderer } from '../../MarkdownRenderer';
import { p1_systemTools } from '../../../generated/tool-client';
import { runtimeAPI } from '../../../api/runtime-api';
import { openExternalUrl } from '../../../utils/externalLinks';
import { Dialog } from '../../Dialog';
import { openExpandableMediaDialog } from '../../shared/ExpandableSecureMedia';
import { SplitDiffPreview } from '../live-stream/SplitDiffPreview';
import { GuideHostProvider, type GuideDiffRendererProps } from './plannotator/host';
import type { DiffFile } from './plannotator/types';
import { plannotatorTheme } from './plannotator-theme';
import { ReviewChatProgress } from './ReviewChatProgress';

const GuideView = lazy(() => import('./plannotator/GuideView').then(module => ({ default: module.GuideView })));

type Props = {
  employeeId: string;
  deviceId?: string;
  teamId?: string;
  path: string;
  onClose(): void;
  embedded?: boolean;
  collapseLocalChanges?: boolean;
  onCommitLocalChanges?(path: string): Promise<void>;
  /** Feature chapters of the loaded review; null while loading. */
  onGuideChange?(guide: NonNullable<Review['guide']> | null): void;
  /** Starts a chat that shows one feature working; draws a Demonstrate button in each feature section. */
  onDemonstrate?(feature: NonNullable<Review['guide']>[number], onStarted: (sessionId: string) => void): Promise<void>;
};

class ReviewLoadError extends Error {}

type ReviewTarget = Pick<Props, 'employeeId' | 'deviceId' | 'teamId'> & (
  { path: string; projectId?: never } | { path?: never; projectId: string }
);

async function requestReview({ employeeId, deviceId, teamId, path, projectId }: ReviewTarget, commit?: string) {
  const scope = projectReadScope();
  const result = await p1_systemTools.system({
    action: 'review_dev_swarm',
    employee_id: employeeId,
    ...(projectId ? { project_id: projectId } : { path }),
    ...(teamId ? { team_id: teamId } : {}),
    ...(commit ? { commit_sha: commit } : {}),
  }, 'Read dev swarm changes from Console', {
    employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false,
  });
  if (scope !== projectReadScope()) throw new ReviewLoadError('The account changed. Reload the review.');
  if (!result.success) {
    const details = result.error ?? '';
    if (/agent unavailable|employee unavailable/i.test(details)) throw new ReviewLoadError('The selected project’s computer has no available Code review agent.');
    if (/needs to be verified|authenticated project preference caller/i.test(details)) throw new ReviewLoadError('The project computer connection needs to be verified.');
    if (/only the computer owner|registered project in this team/i.test(details)) throw new ReviewLoadError('This account cannot review the selected project on this computer.');
    if (/not a Git checkout/i.test(details)) throw new ReviewLoadError('This project copy isn’t a Git checkout. Open Code on the computer with the Git checkout.');
    if (/does not have a GitHub origin/i.test(details)) throw new ReviewLoadError('This checkout has no GitHub origin. Choose a checkout connected to GitHub.');
    if (/GitHub CLI is not available/i.test(details)) throw new ReviewLoadError('GitHub CLI isn’t available to Code on the project computer.');
    if (/GitHub CLI cannot access this repository/i.test(details)) throw new ReviewLoadError('GitHub CLI on the project computer doesn’t have access to this repository.');
    if (/\.aglit\/dev-swarm\.json/.test(details)) throw new ReviewLoadError('Check the committed .aglit/dev-swarm.json. The base and integration branch names must be valid and distinct.');
    if (/check github access/i.test(details)) throw new ReviewLoadError('The project computer couldn’t read the comparison from GitHub. Check GitHub access on that computer.');
    if (result.deferred) throw new ReviewLoadError('The project computer is still preparing the comparison.');
    throw new ReviewLoadError('Couldn’t load dev swarm changes.');
  }
  return result.data;
}

async function loadReview(localTarget: ReviewTarget, commit?: string) {
  const first = await requestReview(localTarget, commit);
  const source = commit !== 'local' && first && 'review_source' in first ? first.review_source : undefined;
  const target: ReviewTarget = source ? {
    employeeId: source.employee_id, deviceId: source.device_id, teamId: localTarget.teamId, projectId: source.project_id,
  } : localTarget;
  const data = source ? await requestReview(target, commit) : first;
  const review = data && 'swarm_review' in data ? data.swarm_review : undefined;
  return review ? { review, target } : undefined;
}

// Last loaded review per computer, project and endpoint: revisiting the tab or
// switching endpoints back shows it at once while a fresh copy loads.
type LoadedReview = { employeeId: string; deviceId?: string; teamId?: string; path: string; revision: string; review: Review; target: ReviewTarget };
const reviewCache = createProjectReadCache<LoadedReview>();
import.meta.hot?.dispose(() => reviewCache.dispose());
const reviewKey = (value: { employeeId: string; deviceId?: string; teamId?: string; path: string; revision: string }) =>
  JSON.stringify([value.employeeId, value.deviceId ?? '', value.teamId ?? '', value.path, value.revision]);

type Review = NonNullable<Awaited<ReturnType<typeof loadReview>>>['review'] & {
  base?: string;
  base_branch?: string;
  integration_branch?: string;
  guide?: { title: string; overview: string; files: { path: string; commit: string; summary?: string }[] }[];
};

type FeedbackScope = ReviewTarget & {
  number: number;
  base: string;
  head: string;
};

function LineFeedback({ scope, file, line, onCancel }: {
  scope: FeedbackScope;
  file: string;
  line: number;
  onCancel(): void;
}) {
  const [comment, setComment] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [status, setStatus] = useState('');
  const inFlight = useRef(false);
  const request = useRef<{ id: string; comment: string } | undefined>(undefined);

  async function send() {
    const text = comment.trim();
    if (!text || inFlight.current || sent) return;
    inFlight.current = true;
    setPending(true);
    setStatus('');
    try {
      const { employeeId, deviceId, teamId, path, projectId } = scope;
      const result = await p1_systemTools.system({
        action: 'prepare_dev_swarm_feedback', employee_id: employeeId,
        ...(projectId ? { project_id: projectId } : { path }),
        ...(teamId ? { team_id: teamId } : {}),
        pull_request: scope.number, base_sha: scope.base, commit_sha: scope.head, file_path: file, head_line: line,
      }, 'Verify the originating chat for this line', {
        employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false,
      });
      if (!result.success) throw Error('Review could not be verified');
      const destination = result.data && 'review_feedback' in result.data ? result.data.review_feedback : undefined;
      if (!destination) {
        setStatus('No verified publishing chat for this line. Nothing was sent.');
        return;
      }
      if (request.current?.comment !== text) request.current = { id: crypto.randomUUID(), comment: text };
      const reply = await runtimeAPI.instance.queuePendingMessage(destination.session_id, `${destination.context}\n\nReviewer feedback:\n${text}`, {
        employeeId: destination.employee_id, clientMessageId: request.current.id, deviceId,
      });
      if (reply.success !== true || reply.sessionId !== destination.session_id) throw Error('Chat did not accept feedback');
      setSent(true);
      setStatus('Sent to the originating chat.');
    } catch {
      setStatus('Could not confirm delivery. Try again without changing your comment to check the same send.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return <form aria-label={`Feedback on added line ${line}`} className="mt-2 space-y-2 rounded-md border border-[var(--aglit-color-border)] p-3 text-xs"
    onSubmit={event => { event.preventDefault(); void send(); }}>
    {!sent && <>
      <label className="block font-semibold">
        Comment on line {line}
        <textarea className="mt-1 block w-full resize-y rounded border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] p-2 text-sm text-[var(--aglit-color-text)]"
          rows={3} maxLength={4000} disabled={pending} value={comment} onChange={event => setComment(event.target.value)} />
      </label>
      <p className="text-[var(--aglit-color-secondary)]">Sends your comment and review context to the chat that published this line.</p>
    </>}
    {status && <p role="status" className="text-[var(--aglit-color-text)]">{status}</p>}
    <div className="flex flex-wrap gap-2">
      {!sent && <button className="rounded bg-black px-3 py-2 text-[var(--aglit-color-on-primary)] disabled:opacity-40" type="submit" disabled={pending || !comment.trim()}>
        {pending ? 'Sending…' : 'Send feedback'}
      </button>}
      <button type="button" disabled={pending} onClick={onCancel} className="rounded border border-[var(--aglit-color-border)] px-3 py-2 disabled:opacity-40">
        {sent ? 'Done' : 'Cancel'}
      </button>
    </div>
  </form>;
}

function GuideMarkdown({ text }: { text: string }) {
  return <MarkdownRenderer content={text} className="min-w-0 break-words text-[var(--aglit-color-secondary)]" />;
}

function FileDiff({ file, local = false, commit, summary, collapsed = false, area }: { file: Review['files'][number]; local?: boolean; commit?: string; summary?: string;
  /** Start closed (grouped lists). */ collapsed?: boolean; /** Group the file is listed under; dropped from the shown path. */ area?: string }) {
  const [open, setOpen] = useState(!commit && !collapsed);
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer break-all px-3 py-2 text-xs">
      {area && file.path.startsWith(area + '/') ? file.path.slice(area.length + 1) : file.path}{' '}
      <span className="font-mono text-emerald-700">+{file.additions}</span>{' '}
      <span className="font-mono text-rose-700">−{file.deletions}</span>
      {commit && <span className="ml-2 font-mono text-[var(--aglit-color-secondary)]">From {commit.slice(0, 8)}</span>}
    </summary>
    <div className="px-3 pb-3 [content-visibility:auto] [contain-intrinsic-size:auto_144px]">
      {summary && <div className="mb-2"><GuideMarkdown text={summary} /></div>}
      {file.patch
        ? <SplitDiffPreview diffText={file.patch} wrap lineNumbers={!local} />
        : <p className="text-xs text-[var(--aglit-color-secondary)]">{local
          ? 'No text diff to display.'
          : 'Open GitHub to see this file.'}</p>}
    </div>
  </details>;
}

// Uncommitted work arrives as one alphabetical list. Group it by the part of the project it
// touches and keep everything closed, so the page reads as a short outline first.
function LocalChangeGroups({ files }: { files: Review['files'] }) {
  const groups = useMemo(() => {
    const byArea = new Map<string, Review['files']>();
    for (const file of files) {
      const parts = file.path.split('/');
      const area = parts.length > 2 && parts[0] === 'packages' ? `${parts[0]}/${parts[1]}` : parts.length > 1 ? parts[0] : 'Top level';
      byArea.set(area, [...(byArea.get(area) ?? []), file]);
    }
    return [...byArea.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  }, [files]);
  const sum = (list: Review['files'], key: 'additions' | 'deletions') => list.reduce((total, file) => total + (file[key] ?? 0), 0);
  return <div className="space-y-2">
    <p className="text-xs text-[var(--aglit-color-secondary)]">
      {files.length} {files.length === 1 ? 'file' : 'files'} in {groups.length} {groups.length === 1 ? 'area' : 'areas'}{' '}
      <span className="font-mono text-emerald-700">+{sum(files, 'additions')}</span>{' '}
      <span className="font-mono text-rose-700">−{sum(files, 'deletions')}</span>. Open an area, then a file, to read its changes.
    </p>
    {groups.map(([area, list]) => <details key={area} className="rounded-lg border border-[var(--aglit-color-border)]">
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 break-all font-semibold">{area}</span>
        <span className="text-xs text-[var(--aglit-color-secondary)]">{list.length} {list.length === 1 ? 'file' : 'files'}</span>
        <span className="font-mono text-xs text-emerald-700">+{sum(list, 'additions')}</span>
        <span className="font-mono text-xs text-rose-700">−{sum(list, 'deletions')}</span>
      </summary>
      <div className="divide-y divide-neutral-200 border-t border-[var(--aglit-color-border)]">
        {list.map(file => <FileDiff key={file.path} file={file} local collapsed area={area === 'Top level' ? undefined : area} />)}
      </div>
    </details>)}
  </div>;
}

function PlannotatorDiff({ files, mountCollapsed, fileScrollTarget, onFileCollapsedChange, onContentHeightChange, feedback }: GuideDiffRendererProps & { feedback?: FeedbackScope }) {
  const file = files[0];
  const [line, setLine] = useState<number>();
  const [open, setOpen] = useState(!mountCollapsed);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (fileScrollTarget) setOpen(true);
  }, [fileScrollTarget]);
  useEffect(() => {
    const details = detailsRef.current;
    if (!details || !onContentHeightChange) return;
    onContentHeightChange(details.offsetHeight);
    const observer = new ResizeObserver(() => onContentHeightChange(details.offsetHeight));
    observer.observe(details);
    return () => observer.disconnect();
  }, [onContentHeightChange]);
  if (!file) return null;
  return <details ref={detailsRef} open={open} onToggle={event => {
    setOpen(event.currentTarget.open);
    onFileCollapsedChange(file.path, !event.currentTarget.open);
  }}>
    <summary className="cursor-pointer break-all border-b border-[var(--aglit-color-border)] px-3 py-2 font-mono text-xs">
      {file.path} <span className="text-emerald-700">+{file.additions}</span>{' '}
      <span className="text-rose-700">−{file.deletions}</span>
    </summary>
    {open && (file.patch ? <SplitDiffPreview diffText={file.patch} wrap lineNumbers
      onSelectAddedLine={feedback && line === undefined ? setLine : undefined}
      addedLineDetail={feedback && line !== undefined ? {
        line, content: <LineFeedback key={line} scope={feedback} file={file.path} line={line} onCancel={() => setLine(undefined)} />,
      } : undefined} /> : <p className="p-3 text-xs text-[var(--aglit-color-secondary)]">Open GitHub to see this file.</p>)}
  </details>;
}

function PublishedGuide({ review, feedback, employeeId, deviceId, onDemonstrate }: Pick<Props, 'employeeId' | 'deviceId' | 'onDemonstrate'> & { review: Review; feedback?: FeedbackScope }) {
  const [starting, setStarting] = useState<number>();
  const [demos, setDemos] = useState<Record<number, { sessionId?: string; error?: string }>>({});
  const demonstrate = async (feature: NonNullable<Review['guide']>[number], index: number, retry = false) => {
    if (!onDemonstrate || starting !== undefined || (!retry && demos[index]?.sessionId)) return;
    setStarting(index);
    setDemos(previous => ({ ...previous, [index]: {} }));
    try { await onDemonstrate(feature, sessionId => setDemos(previous => ({ ...previous, [index]: { sessionId } }))); }
    catch (failure) {
      const error = failure instanceof Error ? failure.message : 'Couldn’t start the chat.';
      setDemos(previous => ({ ...previous, [index]: { ...previous[index], error } }));
    } finally { setStarting(undefined); }
  };
  const [reviewed, setReviewed] = useState<boolean[]>([]);
  const [focusedFile, setFocusedFile] = useState<string | null>(null);
  const [requestStatus, setRequestStatus] = useState('');
  const guide = useMemo(() => {
    const placed = new Set<string>();
    const sections = (review.guide ?? []).map(chapter => ({
      title: chapter.title,
      overview: chapter.overview,
      diffs: chapter.files.map(entry => {
        placed.add(entry.path);
        const summary = entry.summary?.replace(/^From [0-9a-f]+\.\s*/i, '');
        return { file: entry.path, summary: `From ${entry.commit.slice(0, 8)}.${summary ? `\n\n${summary}` : ''}` };
      }),
    }));
    return { title: '', intent: '', sections, unplacedFiles: review.files.filter(file => !placed.has(file.path)).map(file => file.path) };
  }, [review.guide, review.files]);
  const host = useMemo(() => ({
    files: review.files.map((file): DiffFile => {
      const patch = file.patch ?? '';
      const metadata = patch.split(/^@@/m, 1)[0];
      const status = /^rename from /m.test(metadata) ? 'renamed' : /^new file mode /m.test(metadata) ? 'added'
        : /^deleted file mode /m.test(metadata) ? 'deleted' : 'modified';
      return { ...file, patch, status };
    }),
    DiffRenderer: PlannotatorDiff,
    flushFiles: true,
    renderProse: (text: string) => <GuideMarkdown text={text} />,
    getDiffRendererProps: () => ({ feedback }),
    renderSectionAction: onDemonstrate ? (index: number) => {
      const feature = review.guide?.[index];
      if (!feature) return null;
      const mine = demos[index];
      return <div className="min-w-0 space-y-2">
        {!mine?.sessionId && <button type="button" disabled={starting !== undefined} aria-label={`Demonstrate ${feature.title}`} onClick={() => void demonstrate(feature, index)}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-[var(--aglit-color-border)] px-3 text-sm font-medium hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50">
          <Play size={14} className={starting === index ? 'animate-pulse' : undefined} aria-hidden="true" />{starting === index ? 'Starting…' : 'Demonstrate'}</button>}
        {mine?.sessionId && <ReviewChatProgress key={mine.sessionId} employeeId={employeeId} deviceId={deviceId} sessionId={mine.sessionId} kind="demonstration"
          onRetry={starting === undefined ? () => void demonstrate(feature, index, true) : undefined} />}
        {mine?.error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{mine.error}</p>}
      </div>;
    } : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [review.files, review.guide, feedback, onDemonstrate, demos, starting, employeeId, deviceId]);

  const regroupRequest = async () => {
    const request = [
      `Propose feature chapters for ungrouped files in this project review: ${review.url}`,
      `Pinned range: ${review.base ?? 'unknown'} → ${review.head}.`,
      'For each file, suggest an existing or new feature title and a short summary. Only propose guide metadata. Do not amend or rebase commits, force-push, or edit source files.',
      '',
      ...guide.unplacedFiles.map(file => `- ${JSON.stringify(file)}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(request);
      setRequestStatus('Request copied. Paste it into the relevant agent chat.');
    } catch {
      setRequestStatus('Couldn’t copy the request.');
    }
  };

  return <div className="aglit-plannotator min-w-0">
    <style>{plannotatorTheme}</style>
    <GuideHostProvider value={host}>
      <Suspense fallback={<p className="text-sm text-[var(--aglit-color-secondary)]">Loading review…</p>}>
        <GuideView bare guide={{ ...guide, reviewed }} reviewed={reviewed}
          onToggleReviewed={index => setReviewed(previous => guide.sections.map((_, position) => position === index ? !previous[position] : !!previous[position]))}
          focusedFile={focusedFile} onFocusFile={setFocusedFile} fitFileHeights
          unplacedAction={<div className="flex min-w-0 flex-wrap items-center gap-2">
            <button type="button" onClick={regroupRequest} className="min-h-9 rounded-md border border-[var(--aglit-color-border)] px-2 text-xs font-medium hover:bg-[var(--aglit-color-raised)]">Copy regrouping request</button>
            {requestStatus && <span role="status" className="text-xs text-[var(--aglit-color-secondary)]">{requestStatus}</span>}
          </div>} />
      </Suspense>
    </GuideHostProvider>
  </div>;
}

export function DevSwarmReview(props: Props) {
  const scope = useProjectReadScope();
  return <ScopedDevSwarmReview key={scope} {...props} authScope={scope} />;
}

function ScopedDevSwarmReview(props: Props & { authScope: number }) {
  const { authScope } = props;
  const { employeeId, deviceId, teamId, path, onClose, embedded = false, collapseLocalChanges = false } = props;
  const [revision, setRevision] = useState('');
  const [loaded, setLoaded] = useState<LoadedReview>();
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [localOpen, setLocalOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const commitInFlight = useRef(false);
  const [startingCommitChat, setStartingCommitChat] = useState(false);
  const [commitError, setCommitError] = useState('');
  const [mergeState, setMergeState] = useState<{ step: 'confirm' | 'merging' | 'checking' | 'done' | 'failed'; message?: string; through?: string;
    failures?: { name: string; output: string }[] }>();
  // Each merge attempt polls the build check; a newer attempt or Cancel ends the older one.
  const mergeRun = useRef(0);
  useEffect(() => () => { mergeRun.current++; }, []);

  const startCommitChat = async () => {
    if (commitInFlight.current || !props.onCommitLocalChanges) return;
    commitInFlight.current = true;
    setStartingCommitChat(true);
    setCommitError('');
    try {
      await props.onCommitLocalChanges(path);
    } catch (failure) {
      setCommitError(failure instanceof Error ? failure.message : 'Couldn’t start the commit chat.');
    } finally {
      commitInFlight.current = false;
      setStartingCommitChat(false);
    }
  };

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setError('');
    setUnavailable(false);
    const key = reviewKey({ employeeId, deviceId, teamId, path, revision });
    const hit = reviewCache.get(authScope, key);
    if (hit) setLoaded(hit);
    const refresh = async () => {
      try {
        const result = await loadReview({ employeeId, deviceId, teamId, path }, revision || undefined);
        if (!current || authScope !== projectReadScope()) return;
        setError('');
        setUnavailable(!result);
        const next = result ? { employeeId, deviceId, teamId, path, revision, ...result } : undefined;
        if (next) reviewCache.set(authScope, key, next); else reviewCache.delete(authScope, key);
        setLoaded(next);
      } catch (failure) {
        if (!current || authScope !== projectReadScope()) return;
        reviewCache.delete(authScope, key);
        setLoaded(undefined);
        if (current) setError(revision === 'local'
          ? 'Couldn’t read Local changes. Select the employee computer with this project’s Git checkout.'
          : failure instanceof ReviewLoadError ? failure.message : 'Couldn’t load dev swarm changes.');
      } finally {
        // Schedule after completion so slow GitHub requests never overlap.
        if (current && authScope === projectReadScope() && (!revision || revision === 'local')) timer = setTimeout(() => void refresh(), 30_000);
      }
    };
    void refresh();
    return () => { current = false; if (timer) clearTimeout(timer); };
  }, [authScope, employeeId, deviceId, teamId, path, revision, retry]);

  const current = loaded?.employeeId === employeeId && loaded?.deviceId === deviceId && loaded?.teamId === teamId && loaded?.path === path ? loaded : undefined;
  const review = current?.revision === revision ? current.review : undefined;
  const { onGuideChange } = props;
  // With nothing waiting to merge, the uncommitted work is what there is to look at: open on it once.
  const openedLocal = useRef(false);
  useEffect(() => {
    if (!embedded || openedLocal.current || revision || !review) return;
    openedLocal.current = true;
    if (!review.commits.length && review.local_changes?.files.length) setRevision('local');
  }, [embedded, revision, review]);
  useEffect(() => { onGuideChange?.(review ? review.guide ?? [] : null); }, [review, onGuideChange]);
  const local = revision === 'local';
  const feedback = embedded && !local && current && review?.number && review.base
    ? { ...current.target, number: review.number, base: review.base, head: review.head }
    : undefined;
  const pending = !review && !error && !unavailable;
  const selectedIndex = review?.commits.findIndex(commit => commit.sha === revision) ?? -1;
  const commits = review?.commits.slice(Math.max(0, selectedIndex)) ?? [];
  const isMergeCommit = (commit: Review['commits'][number]) => 'is_merge' in commit && commit.is_merge === true;
  const featureCommits = commits.filter(commit => !isMergeCommit(commit));
  const mergeCommits = commits.filter(isMergeCommit);
  const filesByPath = new Map(review?.files.map(file => [file.path, file]));
  const guide = review?.guide ?? [];
  const guidedFiles = new Set(guide.flatMap(chapter => chapter.files.map(file => file.path)));
  const ungroupedFiles = review?.files.filter(file => !guidedFiles.has(file.path)) ?? [];
  const endpoints = current ? [
    ...(embedded ? [{ sha: 'local', title: 'Local (includes uncommitted changes)' }] : []),
    { sha: '', title: `Latest published ${current.review.integration_branch ?? 'dev-swarm'} commit` },
    ...current.review.commits,
  ] : [];
  const nothingToMerge = embedded && current && !current.target.projectId && review && !local && review.files.length === 0;
  const mergeTarget = embedded && current && !current.target.projectId && review && !local && !nothingToMerge && review.commits.length
    ? (revision || review.head) : undefined;
  const mergeRange = async (through: string) => {
    const run = ++mergeRun.current;
    setMergeState({ step: 'merging', through });
    try {
     for (;;) {
      const result = await p1_systemTools.system({
        action: 'merge_dev_swarm_range', employee_id: employeeId, path, commit_sha: through, ...(teamId ? { team_id: teamId } : {}),
      } as Parameters<typeof p1_systemTools.system>[0], `Merge ${review?.integration_branch ?? 'dev-swarm'} through ${through.slice(0, 10)}`, {
        employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false,
      });
      if (!result.success) throw Error(result.error ? String(result.error).replace(/^.*?Error:\s*/, '').slice(0, 400) : 'The project computer did not answer.');
      if (run !== mergeRun.current) return;
      const merged = (result.data as { range_merge?: { pushed: boolean; commit: string; commits: number; fast_forward: boolean; conflicts: string[]; base: string; reason?: string;
        build_check?: { state: string; current?: string | null; message?: string; failures?: { name: string; output: string }[] } } } | undefined)?.range_merge;
      if (!merged) throw Error('The project computer returned no merge result.');
      if (merged.conflicts.length) throw Error(`Conflicts with ${merged.base}: ${merged.conflicts.slice(0, 8).join(', ')}. Sync from ${merged.base} first, then merge again.`);
      // The exact merged tree builds on its own before anything is pushed (scripts/dev/verify-merge-tree.cjs).
      const check = merged.build_check;
      if (check && !merged.pushed) {
        if (check.state === 'failed') {
          setMergeState({ step: 'failed', through, failures: check.failures,
            message: `Not merged: ${merged.base} plus this range doesn’t build on its own. It probably needs a later commit or someone’s uncommitted change.` });
          return;
        }
        if (check.state === 'unavailable') throw Error(`Not merged: ${check.message ?? 'the build check can’t run on this computer.'} Open the project on that computer, or run scripts/dev/merge-into-base.cjs there.`);
        setMergeState({ step: 'checking', through,
          message: `Checking that ${merged.base} plus this range builds on its own${check.current ? ` (${check.current})` : ''}. Agents keep working meanwhile; it pushes when the check passes.` });
        await new Promise(resolve => setTimeout(resolve, 15_000));
        if (run !== mergeRun.current) return;
        continue;
      }
      if (!merged.pushed && merged.reason !== 'nothing_to_merge') throw Error('The merge was not published.');
      setMergeState({ step: 'done', through, message: merged.pushed
        ? `Merged the reviewed range into ${merged.base} as ${merged.commit.slice(0, 8)}${merged.fast_forward ? ' (fast-forward)' : ''}.`
        : 'Nothing to merge.' });
      setRevision('');
      setRetry(value => value + 1);
      return;
     }
    } catch (failure) {
      if (run !== mergeRun.current) return;
      setMergeState({ step: 'failed', through, message: failure instanceof Error ? failure.message : 'The merge was not published.' });
    }
  };
  const githubLink = (target: Review, compact: boolean) => <a href={target.url} target="_blank" rel="noreferrer"
    title={target.number && !target.url.includes('/compare/') ? `GitHub PR #${target.number}` : 'Compare on GitHub'}
    aria-label={target.number && !target.url.includes('/compare/') ? `GitHub PR #${target.number}` : 'Compare on GitHub'}
    onClick={event => { if (openExternalUrl(event.currentTarget.href)) event.preventDefault(); }}
    className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-[var(--aglit-color-border)] px-3 text-xs font-semibold hover:bg-[var(--aglit-color-raised)]`}>
    <GitPullRequest size={14} aria-hidden="true" />{!compact && <>{target.number && !target.url.includes('/compare/') ? `GitHub PR #${target.number}` : 'Compare on GitHub'} <ArrowUpRight size={12} aria-hidden="true" /></>}
  </a>;
  const header = <div className="flex flex-wrap items-center justify-between gap-2">
        {!embedded && <h2 className="text-base font-semibold">Changes</h2>}
        {local && !!review?.files.length && props.onCommitLocalChanges && <button type="button"
          disabled={startingCommitChat || !!error} onClick={() => void startCommitChat()}
          className="min-h-10 rounded-lg border border-[var(--aglit-color-border)] px-3 py-2 text-xs font-semibold hover:bg-[var(--aglit-color-raised)] disabled:opacity-50">
          {startingCommitChat ? 'Starting commit chat…' : 'Commit Local Changes'}
        </button>}
        {local && commitError && <p role="alert" className="w-full text-xs text-[var(--aglit-color-danger)]">{commitError}</p>}
        {review && !local && !embedded && githubLink(review, false)}
      </div>;
  const content = <div className="space-y-4 text-[var(--aglit-color-text)]">
        {embedded ? (local && !!review?.files.length && props.onCommitLocalChanges) || (local && commitError) ? header : null
          : <p className="break-all text-xs text-[var(--aglit-color-secondary)]">{path}</p>}
        {unavailable && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">
          No published comparison is available on this computer. Open the project on a computer with a Git checkout, a GitHub remote, and a published integration branch.
        </p>}
        {current && endpoints.length > 0 && <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-[14rem] flex-1 items-center gap-2 rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] pl-3 text-sm">
            <span className="shrink-0 text-xs text-[var(--aglit-color-secondary)]" title={current.review.base ? `${current.review.base_branch ?? 'Base'} tip ${current.review.base.slice(0, 8)}` : undefined}>
              {current.review.base_branch ?? 'Base'} <span aria-hidden="true">→</span>
            </span>
            <select aria-label="Review endpoint" value={revision} onChange={event => setRevision(event.target.value)}
              className="min-h-10 min-w-0 flex-1 truncate bg-transparent pr-2 font-medium outline-none">
              {endpoints.map(commit => <option key={commit.sha} value={commit.sha}>
                {commit.sha && commit.sha !== 'local' ? `${commit.sha.slice(0, 8)} · ` : ''}{commit.title}
              </option>)}
            </select>
          </label>
          {embedded && review && !local && githubLink(review, true)}
          {nothingToMerge && <span role="status" className="text-xs text-[var(--aglit-color-secondary)]">Nothing to merge</span>}
          {mergeTarget && mergeState?.step !== 'confirm' && <button type="button" disabled={mergeState?.step === 'merging' || mergeState?.step === 'checking'}
            onClick={() => setMergeState({ step: 'confirm', through: mergeTarget })}
            className="min-h-10 rounded-lg bg-[var(--aglit-color-primary)] px-3 text-xs font-semibold text-[var(--aglit-color-on-primary)] hover:opacity-90 disabled:opacity-50">
            {mergeState?.step === 'merging' ? 'Merging…' : mergeState?.step === 'checking' ? 'Checking the build…' : `Merge into ${current.review.base_branch ?? 'base'}`}
          </button>}
          {mergeState?.step === 'checking' && <button type="button" className="min-h-10 rounded-lg border border-[var(--aglit-color-border)] px-3 text-xs"
            onClick={() => { mergeRun.current++; setMergeState(undefined); }}>Stop waiting</button>}
          {mergeTarget && mergeState?.step === 'confirm' && mergeState.through === mergeTarget && <div role="group" aria-label="Confirm merge" className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-[var(--aglit-color-raised)] p-2 text-xs">
            <p className="min-w-0 flex-1">Merge {review?.integration_branch ?? 'dev-swarm'} through <code>{mergeState.through.slice(0, 8)}</code> ({commits.length} commit(s)) into {current.review.base_branch ?? 'the base'} and push? The merged result is built on its own first, without later commits or uncommitted changes, and pushed only if it builds. Later commits stay on {review?.integration_branch ?? 'dev-swarm'}. Commits are merged as published, never rewritten.</p>
            <button type="button" className="min-h-9 rounded-md bg-[var(--aglit-color-primary)] px-3 font-semibold text-[var(--aglit-color-on-primary)]" onClick={() => void mergeRange(mergeState.through!)}>Merge and push</button>
            <button type="button" className="min-h-9 rounded-md border border-[var(--aglit-color-border)] px-3" onClick={() => setMergeState(undefined)}>Cancel</button>
          </div>}
          {mergeState?.message && <p role={mergeState.step === 'failed' ? 'alert' : 'status'} className={`w-full text-xs ${mergeState.step === 'failed' ? 'text-[var(--aglit-color-danger)]' : ''}`}>{mergeState.message}</p>}
          {mergeState?.failures?.map(failure => <details key={failure.name} className="w-full text-xs">
            <summary className="cursor-pointer font-semibold">{failure.name}</summary>
            <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--aglit-color-code)] p-2">{failure.output}</pre>
          </details>)}
        </div>}
        {pending && <div role="status" aria-label="Loading changes" className="space-y-2">
          <div className="h-10 animate-pulse rounded-lg bg-[var(--aglit-color-raised)]" />
          <div className="h-28 animate-pulse rounded-lg bg-[var(--aglit-color-raised)]" />
        </div>}
        {error && <div role="alert" className="flex flex-wrap items-center gap-3 text-xs">
          <p>{review ? 'Couldn’t refresh changes. Showing the last loaded comparison.' : error}</p>
          <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Try again</button>
        </div>}
        {review && <div className="flex flex-col gap-4">
          {!embedded && <details open={(!embedded && !collapseLocalChanges) || localOpen} onToggle={event => setLocalOpen(event.currentTarget.open)} className="space-y-2">
            <summary className="cursor-pointer text-sm font-semibold">Local changes {review.local_changes && <span className="font-normal text-[var(--aglit-color-secondary)]">{review.local_changes.files.length}</span>}</summary>
            {((!embedded && !collapseLocalChanges) || localOpen) && <>
            <p className="text-xs text-[var(--aglit-color-secondary)]">Uncommitted changes in this repo, including staged, unstaged, and untracked files.</p>
            {!review.local_changes && <p className="text-xs text-[var(--aglit-color-secondary)]">{current?.target.projectId
              ? 'Only published changes are loaded from the registered project source.'
              : 'Local changes are unavailable on this computer’s current runtime.'}</p>}
            {review.local_changes && !review.local_changes.files.length && <p className="text-xs text-[var(--aglit-color-secondary)]">No local changes.</p>}
            {review.local_changes?.files_limited && <p className="text-xs text-[var(--aglit-color-secondary)]">Showing the first {review.local_changes.files.length} local files.</p>}
            <div className="divide-y divide-neutral-200 rounded-lg border border-[var(--aglit-color-border)]">
              {review.local_changes?.files.map(file => <FileDiff key={file.path} file={file} local />)}
            </div>
            </>}
          </details>}
          {!local && !nothingToMerge && !review.files.length && !review.commits.length && <p className="text-sm text-[var(--aglit-color-secondary)]">Nothing is waiting to merge: everything published on {review.integration_branch ?? 'dev-swarm'} is already in {review.base_branch ?? 'the base branch'}.</p>}
          {embedded && !local && !!review.local_changes?.files.length && <p className="flex flex-wrap items-center gap-2 text-sm">
            <span>{review.local_changes.files.length}{review.local_changes.files_limited ? '+' : ''} uncommitted {review.local_changes.files.length === 1 ? 'file' : 'files'} on this computer {review.local_changes.files.length === 1 ? 'is' : 'are'} not in this review.</span>
            <button type="button" className="min-h-10 rounded-full border border-[var(--aglit-color-border)] px-3 text-sm font-medium hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500"
              onClick={() => setRevision('local')}>Show uncommitted changes</button>
          </p>}
          {local && <p className="text-sm text-[var(--aglit-color-secondary)]">{review.files.length ? 'Work on this computer that is not committed yet. Step 1 above asks the chats that made it to commit; line feedback opens once it is published.' : 'The working tree matches the base.'}</p>}
          <section key={JSON.stringify([employeeId, deviceId, teamId, path, review.base, review.head])} id="project-review-changes" aria-label="Files changed" className="scroll-mt-4 space-y-2">
            {!embedded && <h3 className="text-sm font-semibold">Published changes {revision && <code>through {revision.slice(0, 8)}</code>}</h3>}
            {!embedded && review.base && <p className="text-xs text-[var(--aglit-color-secondary)]">Default branch <code>{review.base.slice(0, 8)}</code> → <code>{review.head.slice(0, 8)}</code></p>}
            {review.files_limited && <p className="text-xs text-[var(--aglit-color-secondary)]">Showing the first {review.files.length} files.{!local && ' Open GitHub to review the rest.'}</p>}
            {embedded && !local && review.files.length > 0 && feedback && <p className="text-xs text-[var(--aglit-color-secondary)]">
              Open a file and use the comment icon next to an added line to send feedback to its publishing chat.</p>}
            {embedded && !local && !guide.length && ungroupedFiles.length > 0 && <p className="text-sm text-[var(--aglit-color-secondary)]">No feature chapters were published for this range. Files are still available below.</p>}
            {embedded && !local && review.files.length > 0 && <PublishedGuide review={review} feedback={feedback} employeeId={employeeId} deviceId={deviceId} onDemonstrate={props.onDemonstrate} />}
            {local && (embedded ? <LocalChangeGroups files={review.files} />
              : <div className="divide-y divide-neutral-200">{review.files.map(file => <FileDiff key={file.path} file={file} local />)}</div>)}
            {!embedded && guide.map(chapter => <article key={chapter.title + chapter.files[0]?.path} className="rounded-lg border border-[var(--aglit-color-border)]">
              <div className="space-y-3 border-b border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] p-4">
                <h4 className="text-base font-semibold">{chapter.title}</h4>
                {chapter.overview && <GuideMarkdown text={chapter.overview} />}
              </div>
              <div className="divide-y divide-neutral-200">
                {chapter.files.map(entry => {
                  const file = filesByPath.get(entry.path);
                  return file ? <FileDiff key={file.path} file={file} commit={entry.commit} summary={entry.summary} /> : null;
                })}
              </div>
            </article>)}
            {!embedded && ungroupedFiles.length > 0 && <details key={revision} open className="divide-y divide-neutral-200 rounded-lg border border-[var(--aglit-color-border)]">
              <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">Files without a guide ({ungroupedFiles.length})</summary>
              {ungroupedFiles.map(file => <FileDiff key={file.path} file={file} />)}
            </details>}
          </section>
          {[{ label: 'Feature commits', entries: featureCommits, open: !embedded || undefined },
            { label: 'Merge commits', entries: mergeCommits, open: undefined }].map(({ label, entries, open }) => entries.length > 0 && (
          <details key={label} open={open} className="space-y-2">
            <summary className="cursor-pointer text-sm font-semibold">{label} <span className="font-normal text-[var(--aglit-color-secondary)]">{entries.length}</span></summary>
            {entries.map(commit => <article key={commit.sha} className="space-y-2 rounded-lg border border-[var(--aglit-color-border)] p-3 text-xs">
              <p className="break-words font-semibold">{commit.title}</p>
              <p className="flex flex-wrap gap-x-2 text-[var(--aglit-color-secondary)]">
                <code>{commit.sha.slice(0, 7)}</code>
                {commit.chat_url && <a href={commit.chat_url} target="_blank" rel="noreferrer" className="underline">Open chat</a>}
                {commit.comment_url && <a href={commit.comment_url} target="_blank" rel="noreferrer" className="underline">PR comment</a>}
              </p>
              {commit.proofs.length > 0 && <ul aria-label="Todo proof" className="flex flex-wrap gap-2">
                {commit.proofs.map(proof => <li key={proof.url}>
                  <button type="button" title={proof.title}
                    onClick={() => openExpandableMediaDialog({ src: proof.url, kind: proof.kind, title: proof.title })}
                    className="flex max-w-56 items-center gap-2 rounded-md border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] p-1.5 text-left hover:bg-[var(--aglit-color-raised)]">
                    {proof.kind === 'image'
                      ? <img src={proof.url} alt="" referrerPolicy="no-referrer" loading="lazy"
                          className="h-9 w-14 shrink-0 rounded object-cover" />
                      : <span className="flex h-9 w-14 shrink-0 items-center justify-center rounded bg-[var(--aglit-color-raised)]"><Play size={14} /></span>}
                    <span className="truncate pr-1">{proof.title}</span>
                  </button>
                </li>)}
              </ul>}
            </article>)}
          </details>))}
        </div>}
      </div>;
  return embedded ? content : <Dialog isOpen onClose={onClose} title="Status" showHeaderIcon={false} maxWidth="3xl"
    headerContent={<div className="border-b border-[var(--aglit-color-border)] px-4 py-3 pr-12">{header}</div>}>{content}</Dialog>;
}
