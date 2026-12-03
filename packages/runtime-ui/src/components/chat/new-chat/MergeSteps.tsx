import { type ReactNode, useEffect, useState } from 'react';
import type { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { Check, GitMerge, RefreshCw } from 'lucide-react';
import { Dialog } from '../../Dialog';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { NativeUserInputCard } from '../NativeUserInputCard';
import { getPendingNativeInput, submitNativeInputAnswer } from '../nativeUserInputReply';
import type { ProjectChatRequest, StartReviewChat } from './ReviewChatProgress';

export type ReviewFeature = { title: string; overview: string; files: { path: string }[] };
type Props = {
  path: string; reviewActionScope: string;
  review?: ReactNode;
  active: boolean;
  onStartProjectChat?: StartReviewChat;
};

const action = 'inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full border border-[var(--aglit-color-border)] px-3 text-sm font-medium hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

// The merge chat is a plain project chat, not a task, so it skips goals and checklists,
// and one chat per project is reused so it stays easy to find.
const NOT_A_TASK = 'This is coordination, not a task. Do not create or update a goal, a task or a to-do checklist, and do not mark anything complete or ask for a review. Do the steps and report in plain messages.';
function freezeMessage(path: string, auditId: string) {
  return [
    `Start a code freeze for the project checkout at ${path} so its features can be merged. Nothing is locked: the project's chats cooperate when you ask them.`,
    NOT_A_TASK,
    '1. Use p1_system list_project_chats for the exact project. Only entries explicitly marked freeze_eligible may receive a notice: canonical Active task, no Needs Attention, and a verified executing turn. Skip yourself. Recheck immediately before each dispatch and for newly discovered chats. Never fall back to a recent-activity roster.',
    '2. Use p1_chat queue_message only with exact employee_id and session_id and resume_inactive_session=false. Ask only: “At a safe point stop edits to this project and report work ownership, exact paths or hunks, commits or existing evidence, what is unfinished and any blockers. Do not commit or collect new proof.” Record only confirmed recipients; read existing history to resolve ambiguous delivery without waking or blindly retrying a chat. Report blockers or nonresponses.',
    '3. You own preparation. Verify ownership and exact paths or hunks before staging. Reuse attributable commits and genuine revision-linked proof where possible; otherwise use the repository’s scoped commit helper to prepare complete attributable features on the configured integration branch with Guide blocks, and capture genuine proof of the exact revision yourself. Preserve ambiguous, sensitive, incomplete or concurrently edited work. Report unresolved work and missing proof. Do not contact recipients for commits or proof.',
    '4. Inspect the configured branches with p1_system inspect_dev_swarm_checkout. When safe, use sync_dev_swarm_checkout with the inspected base tip as commit_sha and inspect the result. Do not rewrite history. Report conflicts, local changes and unpublished commits with branches and revisions.',
    `5. Associate confirmed recipients with freeze ${auditId}. Release only confirmed recipients with authorized unfinished work that are still explicitly freeze_eligible on immediate recheck. Use queue_message with resume_inactive_session=false. Never wake a chat. Report readiness, blocked, unpublished and unresponsive work in one line prefixed exactly with "Synchronization status ${auditId}: ".`,
    `Before the freeze summary, audit open browser tabs, terminals, live streams and long-running background processes on this project's computer using the supported inventory and control tools. Use creation or ownership records, not titles, URLs, paths or process names alone. Close only unused resources positively attributed to a finished or stopped project chat after rechecking its current state, exact resource identity and that no running, queued or waiting chat uses it. Preserve shared resources, unsaved work or pending input, and anything whose ownership, usage or state you cannot verify. If the tools cannot prove ownership or safely close a resource, leave it alone. Report the before → after counts by resource type, what was preserved and the measured memory reclaimed (or explicitly say unavailable; do not infer it from unrelated host activity). Put this in one plain-text line in your final reply starting exactly with "Freeze resource audit ${auditId}: ", with no Markdown around the prefix.`,
    'Start each freeze or release notice with the exact prefix “Project synchronization notice:”. If the queue rejects it, do not attempt another delivery route. Do not merge or push to the base branch as part of synchronization. Do not deploy or change pipelines. Do not stop, pause or delete other chats.',
  ].join('\n\n');
}

function mergeMessage(path: string, auditId?: string) {
  return [
    `The user requested Merge All for the project checkout at ${JSON.stringify(path)}. This does not mean each feature was reviewed or verified; follow every existing merge and approval gate.`,
    NOT_A_TASK,
    '1. Inspect the checkout with p1_system inspect_dev_swarm_checkout. If inspection is unavailable, stop. If uncommitted changes or unpublished commits remain, list them and ask before proceeding. Never commit another chat’s files during Merge All.',
    '2. Use p1_system check_dev_swarm_range for this path with the inspected integration_tip as commit_sha. Only after it passes, call merge_dev_swarm_range with the same pinned commit_sha and preserve all native approvals and merge gates. Never use a fallback when a gate or tool is unavailable. If either tool reports nothing_to_merge, no push is necessary; proceed to release. Stop on any other failure. Never force-push, rebase or rewrite published history.',
    auditId
      ? `3. Consider only confirmed recipients for freeze ${auditId} on this checkout with affirmative evidence of authorized unfinished work. Recheck the exact project roster immediately before each dispatch; only entries still marked freeze_eligible qualify. Use p1_chat queue_message with resume_inactive_session=false. Never wake or reopen a chat. Send nothing if the recipient list is unavailable or no recipient qualifies.`
      : '3. No freeze was selected for this checkout. Do not resume chats based on previous freezes in this conversation.',
    '4. Start any release notice with the exact prefix “Project synchronization notice:”. Do not bypass a queue refusal. Report the merge outcome and any recipients you released. Include the commit only if there was a merge. Do not deploy or change pipelines.',
  ].join('\n\n');
}

export function demoMessage(path: string, feature: ReviewFeature) {
  return [
    `Demonstrate the feature "${feature.title}" from the project checkout at ${path}, so I can verify it before merging.`,
    feature.overview ? `What it should do:\n${feature.overview}` : '',
    feature.files.length ? `Changed files:\n${feature.files.slice(0, 30).map(file => `- ${file.path}`).join('\n')}` : '',
    'For Console demonstrations, reuse the project host’s verified Dev session. If needed, use the supported aglit-dev console handoff from the signed-in Dev Desktop profile with Anywhere Access already enabled, where launcher use is permitted. Do not change profiles or access settings, copy sign-in links, or share verification codes.',
    'Use Dev running this project’s working tree, on the browser, simulator or device the feature targets. Never use Staging for this pre-release review. Exercise the feature and report the observed result and exact steps. Start your final message with Demonstration complete: only if you observed it working and can include this chat’s visual proof. Embed each screenshot as a Markdown image using its session asset URL, or link the captured recording. If Dev is unavailable, the feature fails, or no visual proof can be captured, start with Demonstration blocked: and give the specific reason. Do not mark unfinished proof todos done or edit, commit, push or deploy anything.',
  ].filter(Boolean).join('\n\n');
}

export function MergeSteps({ path, reviewActionScope, review, active, onStartProjectChat }: Props) {
  const [busy, setBusy] = useState('');
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [started, setStarted] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState('');
  const run = async (key: string, task: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key); setError('');
    try { await task(); setStarted(previous => new Set(previous).add(key)); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Couldn’t start the chat.'); }
    finally { setBusy(''); }
  };
  const coordinatorKey = `aglit.review-merge-state:${reviewActionScope}`;
  const [coordinator, setCoordinator] = useState<(ProjectChatRequest & { step: 'freeze' | 'merge'; auditId?: string }) | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(coordinatorKey) ?? 'null');
    } catch { return null; }
  });
  const [pendingInput, setPendingInput] = useState<SessionPausedAction>();
  const [answeredInput, setAnsweredInput] = useState<string>();
  const [auditSummary, setAuditSummary] = useState<{ auditId: string; text: string }>();
  const [syncSummary, setSyncSummary] = useState<{ auditId: string; text: string }>();
  useEffect(() => {
    if (!active || !coordinator) return;
    const { sessionId, employeeId, deviceId, requestId } = coordinator;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        if (document.visibilityState === 'hidden') return;
        const result = await getRuntimeAPI().getChat(sessionId, employeeId,
          { includeMessages: true, includeToolExecutions: false, messageLimit: 30 }, deviceId,
          { fresh: true, revalidateAuthorization: true, timeoutMs: 5000 });
        if (!current) return;
        const chat = (result.conversation ?? result.chat) as SessionConversation | undefined;
        const scopedChat = result.success !== false && chat?.id === sessionId && chat.employeeId === employeeId &&
          (!deviceId || chat.sessionContext?.deviceId === deviceId) ? chat : undefined;
        const latestRequest = scopedChat?.messages?.filter(message => message.role === 'user' && !message.hidden && message.status !== 'queued').at(-1);
        const belongsToStep = latestRequest?.content?.trimEnd().endsWith(`\n\nProject action request: ${requestId}`);
        const paused = getPendingNativeInput(scopedChat?.pausedAction, sessionId, employeeId);
        setPendingInput(belongsToStep && latestRequest && paused &&
          new Date(paused.createdAt).getTime() >= new Date(latestRequest.timestamp).getTime() ? paused : undefined);
        const auditId = coordinator.auditId;
        if (scopedChat && auditId) {
          const prefix = `Freeze resource audit ${auditId}: `;
          const report = scopedChat.messages?.filter(message => message.role === 'assistant')
            .flatMap(message => message.content?.split('\n') ?? [])
            .filter(line => line.startsWith(prefix)).at(-1)?.slice(prefix.length).trim();
          if (report) setAuditSummary({ auditId, text: report });
          const statusPrefix = `Synchronization status ${auditId}: `;
          const status = scopedChat.messages?.filter(message => message.role === 'assistant')
            .flatMap(message => message.content?.split('\n') ?? [])
            .filter(line => line.startsWith(statusPrefix)).at(-1)?.slice(statusPrefix.length).trim();
          if (status) setSyncSummary({ auditId, text: status });
        } else {
          setAuditSummary(undefined);
        }
      } catch { if (current) setPendingInput(undefined); }
      finally { if (current) timer = setTimeout(() => void refresh(), 5000); }
    };
    void refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [active, coordinator]);
  const mergeChat = async (message: string, step: 'freeze' | 'merge', auditId?: string) => {
    if (!onStartProjectChat) throw Error('Open this project on the Projects page to start its chats.');
    await onStartProjectChat(path, message, request => {
      const next = { ...request, step, auditId };
      setPendingInput(undefined);
      setCoordinator(next);
      try { localStorage.setItem(coordinatorKey, JSON.stringify(next)); } catch {}
    }, 'beside-projects');
  };
  const freeze = () => run('freeze', () => {
    const auditId = crypto.randomUUID();
    return mergeChat(freezeMessage(path, auditId), 'freeze', auditId);
  });
  const question = (waitingStep: 'freeze' | 'merge') => {
    if (coordinator?.step !== waitingStep || pendingInput?.sessionId !== coordinator.sessionId ||
      !pendingInput.userInputRequest || pendingInput.id === answeredInput) return null;
    return <div className="w-full sm:pl-9">
      <NativeUserInputCard key={pendingInput.id} request={pendingInput.userInputRequest} answerInPlace
        onAnswer={async answers => {
          await submitNativeInputAnswer(pendingInput, answers, coordinator.deviceId);
          setAnsweredInput(pendingInput.id);
        }} />
    </div>;
  };
  const label = (key: string, idle: string) => busy === key ? 'Starting…' : started.has(key) ? 'Started' : idle;
  const icon = (key: string, Idle: typeof RefreshCw) => started.has(key) && busy !== key ? <Check size={14} aria-hidden="true" /> : <Idle size={14} aria-hidden="true" />;
  return <>
    <section aria-label="Synchronize" className="space-y-3 rounded-2xl border border-[var(--aglit-color-border)] p-4">
      <h2 className="text-sm font-semibold">Synchronize</h2>
      <p className="text-sm text-[var(--aglit-color-secondary)]">Bring your configured base branch into the integration branch SI employees work on. This asks actively working project tasks to temporarily stop edits so Oncall can prepare feature commits and evidence for you to review below.</p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={action} disabled={Boolean(busy) || !onStartProjectChat} onClick={() => void freeze()}>{icon('freeze', RefreshCw)}{label('freeze', 'Synchronize')}</button>
        <button type="button" className={action} disabled={Boolean(busy) || !onStartProjectChat} onClick={() => setConfirmMerge(true)}><GitMerge size={14} aria-hidden="true" />Merge All</button>
      </div>
      {coordinator?.auditId && coordinator.step === 'freeze' && <p role="status" className="break-words text-sm text-[var(--aglit-color-secondary)]">
        {syncSummary?.auditId === coordinator.auditId ? syncSummary.text : 'Synchronization requested. Follow Oncall for freeze and sync progress.'}
      </p>}
        {question('freeze')}
        {auditSummary && auditSummary.auditId === coordinator?.auditId && <div className="w-full min-w-0 text-xs sm:pl-9">
          <h4 className="font-semibold">Resource cleanup</h4>
          <p className="break-words text-[var(--aglit-color-secondary)]">{auditSummary.text}</p>
        </div>}
        {question('merge')}
      {busy === 'merge' && <p role="status" className="text-sm">Starting merge review…</p>}
      {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
    </section>
    {active && review && <div className="min-w-0">{review}</div>}
    {active && confirmMerge && <Dialog isOpen onClose={() => setConfirmMerge(false)} title="Merge All?" maxWidth="sm"
      description="We recommend you review each feature below and merge individual features. This could cause in-progress work to be merged that isn’t completed yet.">
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={action} onClick={() => setConfirmMerge(false)}>Cancel</button>
        <button type="button" className={action} disabled={Boolean(busy)} onClick={() => {
          setConfirmMerge(false);
          void run('merge', () => {
            const auditId = coordinator?.auditId;
            return mergeChat(mergeMessage(path, auditId), 'merge', auditId);
          });
        }}>Merge All</button>
      </div>
    </Dialog>}
  </>;
}
