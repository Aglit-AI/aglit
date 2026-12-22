import { createProjectReadCache, projectReadScope, useProjectReadScope } from './project-read-cache';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, FlaskConical, GitPullRequest, Play } from 'lucide-react';
import { MarkdownRenderer } from '../../MarkdownRenderer';
import { p1_systemTools } from '../../../generated/tool-client';
import { runtimeAPI } from '../../../api/runtime-api';
import { openExternalUrl } from '../../../utils/externalLinks';
import { Dialog } from '../../Dialog';
import { openExpandableMediaDialog } from '../../shared/ExpandableSecureMedia';
import { VirtualList } from '../../shared/VirtualList';
import { SplitDiffPreview } from '../live-stream/SplitDiffPreview';
import { GuideHostProvider, type GuideDiffRendererProps } from './plannotator/host';
import type { DiffFile } from './plannotator/types';
import { plannotatorTheme } from './plannotator-theme';
import type { FeatureEvidence, FeatureQaRequest } from './feature-qa';
import { ReviewTaskProof, useReviewTaskProofIndex, type ReviewProofCommit } from './ReviewTaskProof';
import { ReviewChatProgress, type ProjectChatRequest, type ReviewChatStarted } from './ReviewChatProgress';
import { FeatureMergeButton, type FeatureMergeRequest } from './featureMerge';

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
  onMergeFeature?(request: FeatureMergeRequest): Promise<void>;
  /** Feature chapters of the loaded review; null while loading. */
  onGuideChange?(guide: NonNullable<Review['guide']> | null): void;
  onQaTest?(request: FeatureQaRequest, onStarted: ReviewChatStarted): Promise<void>;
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
    if (/connection was refused|needs to be verified|authenticated project preference caller/i.test(details)) throw new ReviewLoadError('The project computer refused the connection. Try again.');
    if (/current team access/i.test(details)) throw new ReviewLoadError('This account no longer has access to this team’s projects.');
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

type ReviewCommit = ReviewProofCommit & {
  is_merge?: boolean;
  comment_url?: string;
  proofs: FeatureEvidence[];
};
type ReviewGuide = { title: string; overview: string; files: { path: string; commit: string; summary?: string }[] }[];
type Review = NonNullable<Awaited<ReturnType<typeof loadReview>>>['review'] & {
  base?: string;
  base_branch?: string;
  integration_branch?: string;
  guide?: (ReviewGuide[number] & { evidence_commits?: string[]; merge_candidate?: { key: string; commits: string[] } })[];
};

type FeedbackScope = ReviewTarget & {
  number: number;
  base: string;
  head: string;
  reviewUrl: string;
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
  const [unroutable, setUnroutable] = useState(false);
  const [status, setStatus] = useState('');
  const inFlight = useRef(false);
  const request = useRef<{ id: string; comment: string } | undefined>(undefined);

  async function send() {
    const text = comment.trim();
    if (!text || inFlight.current || sent) return;
    inFlight.current = true;
    setPending(true);
    setUnroutable(false);
    setStatus('');
    try {
      const { employeeId, deviceId, teamId, path, projectId } = scope;
      if (request.current?.comment !== text) request.current = { id: crypto.randomUUID(), comment: text };
      // The project computer verifies the publishing chat and delivers the comment as this account,
      // so team members can comment without reaching the owner's chat themselves.
      const input = {
        action: 'prepare_dev_swarm_feedback', employee_id: employeeId,
        ...(projectId ? { project_id: projectId } : { path }),
        ...(teamId ? { team_id: teamId } : {}),
        pull_request: scope.number, base_sha: scope.base, commit_sha: scope.head, file_path: file, head_line: line,
        comment: text, client_message_id: request.current.id,
      } as const;
      const execution = {
        employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false,
      } as const;
      let result = await p1_systemTools.system(input, 'Send a review comment to the publishing chat', execution);
      // A project computer on an older Desktop refuses the comment arguments. Unless it refused the
      // account itself, verify the line the earlier way and send the comment from here.
      if (!result.success && !/only the computer owner|current team access|registered project in this team/i.test(result.error ?? '')) {
        const { comment: _comment, client_message_id: _clientMessageId, ...verifyOnly } = input;
        result = await p1_systemTools.system(verifyOnly, 'Verify the originating chat for this line', execution);
      }
      if (!result.success) throw Error('Review could not be verified');
      const destination = result.data && 'review_feedback' in result.data ? result.data.review_feedback : undefined;
      if (!destination) {
        setUnroutable(true);
        setStatus('Nothing was sent: the publishing chat couldn’t be verified. You can copy your feedback with the review link and line number.');
        return;
      }
      if (!('delivered' in destination) || destination.delivered !== true) {
        const reply = await runtimeAPI.instance.queuePendingMessage(destination.session_id, `${destination.context}\n\nReviewer feedback:\n${text}`, {
          employeeId: destination.employee_id, clientMessageId: request.current.id, deviceId,
        });
        if (reply.success !== true || reply.sessionId !== destination.session_id) throw Error('Chat did not accept feedback');
      }
      setSent(true);
      setStatus('Sent to the originating chat.');
    } catch {
      setStatus('Could not confirm delivery. Try again without changing your comment to check the same send.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  async function copyFeedback() {
    try {
      await navigator.clipboard.writeText(`Code review: ${scope.reviewUrl}\nAdded line: ${file}:${line} (head ${scope.head})\n\nReviewer feedback:\n${comment.trim()}`);
      setStatus('Feedback copied with its review context. Nothing was sent.');
    } catch {
      setStatus('Couldn’t copy the feedback. Your draft is still here.');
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
      {!sent && <button className="rounded bg-[var(--aglit-color-primary)] px-3 py-2 text-[var(--aglit-color-on-primary)] disabled:opacity-40" type="submit" disabled={pending || !comment.trim()}>
        {pending ? 'Sending…' : 'Send feedback'}
      </button>}
      {unroutable && <button type="button" disabled={pending || !comment.trim()} onClick={() => void copyFeedback()}
        className="rounded border border-[var(--aglit-color-border)] px-3 py-2 disabled:opacity-40">Copy feedback</button>}
      <button type="button" disabled={pending} onClick={onCancel} className="rounded border border-[var(--aglit-color-border)] px-3 py-2 disabled:opacity-40">
        {sent ? 'Done' : 'Cancel'}
      </button>
    </div>
  </form>;
}

function FeatureDescription({ text }: { text: string }) {
  const compact = text.trim().replace(/\s+/g, ' ');
  const prose = <MarkdownRenderer content={text} className="min-w-0 break-words text-xs text-[var(--aglit-color-secondary)]" />;
  if (compact.length <= 160 && !text.trim().includes('\n')) return prose;
  return <details className="group min-w-0 text-xs text-[var(--aglit-color-secondary)]">
    <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500">
      <span className="font-medium underline">Feature description</span>
      <span className="mt-1 line-clamp-2 break-words group-open:hidden">{compact}</span>
    </summary>
    <div className="mt-1">{prose}</div>
  </details>;
}

function EvidenceLinks({ evidence }: { evidence: FeatureEvidence[] }) {
  return <ul aria-label="Feature evidence" className="flex flex-wrap gap-1.5 text-xs">
    {evidence.map(({ kind, url, title }) => <li key={url} className="min-w-0 max-w-full">
      {kind === 'image' || kind === 'video'
        ? <button type="button" title={title} onClick={() => openExpandableMediaDialog({ src: url, kind, title })}
            className="flex min-h-9 max-w-56 items-center gap-1.5 rounded-md border border-[var(--aglit-color-border)] p-1 text-left hover:bg-[var(--aglit-color-raised)]">
            {kind === 'image'
              ? <img src={url} alt="" referrerPolicy="no-referrer" loading="lazy" className="h-7 w-10 shrink-0 rounded object-cover" />
              : <Play size={14} aria-hidden="true" />}
            <span className="truncate">{title}</span>
          </button>
        : <a href={url} title={title} target="_blank" rel="noreferrer" className="inline-flex min-h-9 max-w-56 items-center gap-1 rounded-md border border-[var(--aglit-color-border)] px-2 hover:bg-[var(--aglit-color-raised)]">
          <span className="truncate">{title}</span><ArrowUpRight size={13} aria-hidden="true" />
        </a>}
    </li>)}
  </ul>;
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

function PublishedGuide({ review, feedback, onQaTest, onMergeFeature, proofIndex, proofDeviceId }: Pick<Props, 'onQaTest' | 'onMergeFeature'> & {
  review: Review; feedback?: FeedbackScope;
  proofIndex: ReturnType<typeof useReviewTaskProofIndex>; proofDeviceId?: string;
}) {
  const [starting, setStarting] = useState<number>();
  const [demos, setDemos] = useState<Record<number, { request?: ProjectChatRequest; error?: string }>>({});
  const testFeature = async (feature: FeatureQaRequest['feature'], evidence: FeatureEvidence[], index: number, retry = false) => {
    if (!onQaTest || starting !== undefined || (!retry && demos[index]?.request)) return;
    setStarting(index);
    setDemos(previous => ({ ...previous, [index]: {} }));
    try { await onQaTest({ head: review.head, feature, evidence }, request => setDemos(previous => ({ ...previous, [index]: { request } }))); }
    catch (failure) {
      const error = failure instanceof Error ? failure.message : 'Couldn’t start the chat.';
      setDemos(previous => ({ ...previous, [index]: { ...previous[index], error } }));
    } finally { setStarting(undefined); }
  };
  const [reviewed, setReviewed] = useState<boolean[]>([]);
  const [focusedFile, setFocusedFile] = useState<string | null>(null);
  const [requestStatus, setRequestStatus] = useState('');
  const proofsByCommit = useMemo(() => new Map<string, FeatureEvidence[]>(review.commits.map((commit: ReviewCommit) => [commit.sha, commit.proofs])), [review.commits]);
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
    renderProse: (text: string) => <MarkdownRenderer content={text} className="min-w-0 break-words text-[var(--aglit-color-secondary)]" />,
    renderSectionOverview: (text: string) => <FeatureDescription text={text} />,
    getDiffRendererProps: () => ({ feedback }),
    renderSectionAction: (index: number) => {
      const feature = review.guide?.[index];
      if (!feature) return null;
      const commits = review.commits.filter((commit: ReviewCommit) => feature.files.some(file => file.commit === commit.sha));
      const mine = demos[index];
      const evidence: FeatureEvidence[] = [...new Map<string, FeatureEvidence>((feature.evidence_commits ?? []).flatMap((commit: string) => proofsByCommit.get(commit) ?? []).map((proof: FeatureEvidence) => [proof.url, proof] as const)).values()];
      return <div className="min-w-0 space-y-2">
        <ReviewTaskProof commits={commits} index={proofIndex} deviceId={proofDeviceId} />
        {evidence.length ? <EvidenceLinks evidence={evidence} /> : <p className="text-xs text-[var(--aglit-color-secondary)]">
          <strong>No feature evidence attached.</strong> Contributors: attach a screenshot, recording, audio, or another artifact from this feature’s revision.
        </p>}
        {onQaTest && !mine?.request && <button type="button" disabled={starting !== undefined} aria-label={`QA Test ${feature.title}`} onClick={() => void testFeature(feature, evidence, index)}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-[var(--aglit-color-border)] px-3 text-sm font-medium hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50">
          <FlaskConical size={14} aria-hidden="true" />{starting === index ? 'Requesting QA…' : 'QA Test'}</button>}
        {mine?.request && <ReviewChatProgress key={mine.request.requestId} {...mine.request} kind="qa"
          onRetry={starting === undefined ? () => void testFeature(feature, evidence, index, true) : undefined} />}
        {mine?.error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{mine.error}</p>}
      </div>;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [review.files, review.guide, review.head, review.commits, feedback, onQaTest, demos, starting, proofsByCommit, proofIndex, proofDeviceId]);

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
    <GuideHostProvider value={{ ...host, renderMergeAction: onMergeFeature ? index => {
      const feature = review.guide?.[index];
      if (!feature) return null;
      const candidate = feature.merge_candidate;
      const request = candidate && review.base && review.base_branch && review.integration_branch && !review.files_limited
        ? { ...candidate, title: feature.title, base: review.base, head: review.head, baseBranch: review.base_branch, integrationBranch: review.integration_branch }
        : undefined;
      const dirty = !!(review.local_changes?.files.length || review.local_changes?.files_limited);
      return <FeatureMergeButton key={JSON.stringify([review.base, review.head, candidate?.key, index])} title={feature.title}
        request={dirty ? undefined : request} reason={dirty ? 'The selected checkout has uncommitted changes.' : 'The complete feature commit set is unavailable.'} onMerge={onMergeFeature} />;
    } : undefined }}>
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

function RecentlyMergedFeatures({ commits, target, repository, open }: {
  commits: ReviewProofCommit[];
  target: ReviewTarget;
  repository?: string;
  open: boolean;
}) {
  const proofIndex = useReviewTaskProofIndex(target, commits, repository);
  return <details open={open} className="space-y-2">
    <summary className="cursor-pointer text-sm font-semibold">Recently merged</summary>
    <p className="text-xs text-[var(--aglit-color-secondary)]">These changes are already on the base branch and are not included in merge actions.</p>
    <VirtualList items={commits} itemKey={commit => commit.sha} estimatedHeight={100} gap={8}>
      {commit => <article className="space-y-2 rounded-lg border border-[var(--aglit-color-border)] p-3 text-xs">
        <h4 className="break-words font-semibold">{commit.title}</h4>
        <code className="text-[var(--aglit-color-secondary)]">{commit.sha.slice(0, 7)}</code>
        <ReviewTaskProof commits={[commit]} index={proofIndex} deviceId={target.deviceId} />
      </article>}
    </VirtualList>
  </details>;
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
    ? { ...current.target, number: review.number, base: review.base, head: review.head, reviewUrl: review.url }
    : undefined;
  const pending = !review && !error && !unavailable;
  const allCommits: ReviewCommit[] = review?.commits ?? [];
  const selectedIndex = allCommits.findIndex(commit => commit.sha === revision);
  const commits = allCommits.slice(Math.max(0, selectedIndex));
  const isMergeCommit = (commit: ReviewCommit) => commit.is_merge === true;
  const featureCommits = commits.filter(commit => !isMergeCommit(commit));
  const proofScope = current?.target ?? { employeeId, deviceId };
  const repository = review?.url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\//)?.[1];
  const proofIndex = useReviewTaskProofIndex(proofScope, local ? [] : featureCommits, repository);
  const mergeCommits = commits.filter(isMergeCommit);
  const filesByPath = new Map(review?.files.map(file => [file.path, file]));
  const guide: ReviewGuide = review?.guide ?? [];
  const guidedFiles = new Set(guide.flatMap(chapter => chapter.files.map(file => file.path)));
  const ungroupedFiles = review?.files.filter(file => !guidedFiles.has(file.path)) ?? [];
  const endpoints = current ? [
    ...(embedded ? [{ sha: 'local', title: 'Local (includes uncommitted changes)' }] : []),
    { sha: '', title: `Latest published ${current.review.integration_branch ?? 'dev-swarm'} commit` },
    ...current.review.commits,
  ] : [];
  const nothingToMerge = embedded && current && !current.target.projectId && review && !local && review.files.length === 0;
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
          <label className="flex min-w-[14rem] flex-1 items-center gap-2 rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] pl-3 text-sm focus-within:ring-2 focus-within:ring-[var(--aglit-color-text)]">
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
            {embedded && !local && review.files.length > 0 && <PublishedGuide key={review.head} review={review} feedback={feedback} onQaTest={props.onQaTest} onMergeFeature={props.onMergeFeature} proofIndex={proofIndex} proofDeviceId={proofScope.deviceId} />}
            {local && (embedded ? <LocalChangeGroups files={review.files} />
              : <div className="divide-y divide-neutral-200">{review.files.map(file => <FileDiff key={file.path} file={file} local />)}</div>)}
            {!embedded && guide.map(chapter => <article key={chapter.title + chapter.files[0]?.path} className="rounded-lg border border-[var(--aglit-color-border)]">
              <div className="space-y-3 border-b border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] p-4">
                <h4 className="text-base font-semibold">{chapter.title}</h4>
                {chapter.overview && <GuideMarkdown text={chapter.overview} />}
                {!local && <ReviewTaskProof commits={featureCommits.filter(commit => chapter.files.some(file => file.commit === commit.sha))} index={proofIndex} deviceId={proofScope.deviceId} />}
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
            <VirtualList items={entries} itemKey={commit => commit.sha} estimatedHeight={100} gap={8}>
            {commit => <article className="space-y-2 rounded-lg border border-[var(--aglit-color-border)] p-3 text-xs">
              <p className="break-words font-semibold">{commit.title}</p>
              <p className="flex flex-wrap gap-x-2 text-[var(--aglit-color-secondary)]">
                <code>{commit.sha.slice(0, 7)}</code>
                {commit.comment_url && <a href={commit.comment_url} target="_blank" rel="noreferrer" className="underline">PR comment</a>}
              </p>
              {!isMergeCommit(commit) && <ReviewTaskProof commits={[commit]} index={proofIndex} deviceId={proofScope.deviceId} hasExtraProof={commit.proofs.length > 0} />}
              {commit.proofs.length > 0 && <EvidenceLinks evidence={commit.proofs} />}
            </article>}
            </VirtualList>
          </details>))}
          {embedded && current && !!review.recently_merged?.length && <RecentlyMergedFeatures
            commits={review.recently_merged} target={current.target}
            repository={review.url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\//)?.[1]}
            open={!review.commits.length} />}
        </div>}
      </div>;
  return embedded ? content : <Dialog isOpen onClose={onClose} title="Status" showHeaderIcon={false} maxWidth="3xl"
    headerContent={<div className="border-b border-[var(--aglit-color-border)] px-4 py-3 pr-12">{header}</div>}>{content}</Dialog>;
}
