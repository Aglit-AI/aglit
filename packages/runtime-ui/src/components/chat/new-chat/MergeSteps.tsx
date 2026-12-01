import { type ReactNode, useEffect, useState } from 'react';
import type { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { Check, GitMerge, Play } from 'lucide-react';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { p1_chatTools } from '../../../generated/tool-client';
import { navigateToRemoteScopedChatSession } from '../../../utils/remoteScopedNavigation';
import { useChatCompanionPageStore } from '../../../stores/chatCompanionPageStore';
import { NativeUserInputCard } from '../NativeUserInputCard';
import { getPendingNativeInput, submitNativeInputAnswer } from '../nativeUserInputReply';
import { ASK_ONCALL_TITLE } from './AskOncallButton';
import type { StartReviewChat } from './ReviewChatProgress';

export type ReviewFeature = { title: string; overview: string; files: { path: string }[] };
type Props = {
  employeeId: string; deviceId?: string; teamId?: string; path: string;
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
    '1. Find every chat that worked in this project in the last 24 hours (p1_system list_project_chats with this path if it is available, otherwise p1_chat list and keep the chats whose working directory is this project). Skip this chat.',
    '2. Ask each one, with p1_chat queue_message for a running chat or send_message with completion_mode=queued for an idle one (never wait for a chat to finish inside the send; with many chats that fails): "Code freeze: get your work for this project into a mergeable state now. Commit and push only your own paths to the integration branch with node scripts/dev/commit-owned-paths.cjs --branch <integration-branch>. Include a Guide block so Review can show the feature: start with Guide: <slug> | <title>, give a short overview, and add a * <path> entry describing what changed for each file. In your final freeze reply include the steps to see the feature working and a screenshot or recording showing the actual result; if proof is unavailable, say what you could not verify. Close only resources you opened for this project and no longer need: browser tabs, terminals, live streams, background processes and temporary files. Preserve anything other work uses, unsaved work and anything you cannot attribute. Then reply READY with your commit SHAs, or BLOCKED with the reason, and include what you kept and why. Make no further edits in this project until you are told to continue."',
    '3. Keep a recipient list for this freeze, keyed by employee_id and session_id. Record a recipient only after its queue accepts the notice or its history confirms delivery. Ask each recipient to include any unfinished work in its reply, or explicitly say it has none. Collect replies for up to 30 minutes by reading the chats (p1_chat get), a few minutes apart. A send that returned an error may still have been delivered: check that chat\u2019s history before sending again. Each time you check, list the project chats again and send the same request to any chat that started after your first list. Then report READY, BLOCKED and unresponsive chats and any leftover local changes. The next step is the Review tab of the Projects page.',
    '4. Before handing off to Review, handle the sync yourself. Once the freeze is ready, inspect this path with p1_system inspect_dev_swarm_checkout. Bring the configured base branch into the integration checkout using sync_dev_swarm_checkout with the inspected base tip as commit_sha. If already current, do not change anything. Check for refused syncs or pushes, inspect the resulting checkout, and report the branches, revisions and outcome. Preserve uncommitted and unpublished work; never force-push or rewrite history. If you cannot safely sync, report the specific blocker instead of declaring the checkout ready.',
    '5. When I ask you to merge, follow the merge steps I send. If I ask you to resume without merging, resume only confirmed recipients of this freeze who still have unfinished project work, in batches of at most five.',
    `Before the freeze summary, audit open browser tabs, terminals, live streams and long-running background processes on this project's computer using the supported inventory and control tools. Use creation or ownership records, not titles, URLs, paths or process names alone. Close only unused resources positively attributed to a finished or stopped project chat after rechecking its current state, exact resource identity and that no running, queued or waiting chat uses it. Preserve shared resources, unsaved work or pending input, and anything whose ownership, usage or state you cannot verify. If the tools cannot prove ownership or safely close a resource, leave it alone. Report the before → after counts by resource type, what was preserved and the measured memory reclaimed (or explicitly say unavailable; do not infer it from unrelated host activity). Put this in one plain-text line in your final reply starting exactly with "Freeze resource audit ${auditId}: ", with no Markdown around the prefix.`,
    'Do not merge or push to the base branch until I ask. Do not deploy or change pipelines. Do not stop, pause or delete other chats.',
  ].join('\n\n');
}

function mergeMessage(path: string) {
  return [
    `Looks good to merge. The features in the project checkout at ${path} are reviewed and verified. Merge them, then let the project's other chats resume.`,
    NOT_A_TASK,
    '1. Check first (p1_system inspect_dev_swarm_checkout with this path if it is available, otherwise git status and git log against the base branch). If uncommitted changes or unpublished commits remain, list them with the chats they likely belong to and ask me before going on. Never commit another chat\u2019s files.',
    '2. Merge the reviewed integration branch into the base branch: p1_system check_dev_swarm_range then merge_dev_swarm_range with this path if they are available, otherwise this project\u2019s own documented merge procedure. If either tool returns range_merge.reason=nothing_to_merge, nothing was pushed and there is no failure: go straight to the resume step. Never force-push, rebase or rewrite published history. If the merge or its checks fail, stop and report what failed.',
    '3. Start from the recipient list for this freeze, never the full project roster. Resume only confirmed freeze recipients with affirmative evidence of remaining project work, such as an open project task, pending project todos or a specific unfinished step in their reply. The fact that a chat answered the freeze or recently ran is not evidence of unfinished work. If unsure, omit it. Send in batches of at most five, confirming the queue accepted one batch before starting the next. Use p1_chat queue_message for running chats or send_message with completion_mode=queued for idle ones. Say whether the merge succeeded at <commit> or there was nothing to merge, and ask the chat to sync from the base branch and continue its unfinished work.',
    '4. Report the merge outcome and which chats you resumed. Include the commit only if there was a merge. Do not deploy or change pipelines.',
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

export function MergeSteps({ employeeId, deviceId, path, review, active, onStartProjectChat }: Props) {
  const [busy, setBusy] = useState('');
  const [started, setStarted] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState('');
  const run = async (key: string, task: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key); setError('');
    try { await task(); setStarted(previous => new Set(previous).add(key)); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Couldn’t start the chat.'); }
    finally { setBusy(''); }
  };
  // Freeze and merge run in an Oncall chat opened fullscreen beside Projects, so the user
  // watches the features being merged in.
  const projectChat = (message: string, onStarted: (sessionId: string) => void) => {
    if (!onStartProjectChat) throw Error('Open this project on the Projects page to start its chats.');
    return onStartProjectChat(path, message, `${ASK_ONCALL_TITLE} · Code freeze`, onStarted, 'beside-projects');
  };
  // Freeze and merge go to the same chat for this project; a new one starts if that chat
  // cannot take the message. Whichever employee the page is on runs it.
  const chatKey = `aglit.merge-chat:${deviceId ?? ''}:${employeeId}:${path}`;
  const [coordinator, setCoordinator] = useState<{ id: string; step: 'freeze' | 'merge'; auditId?: string } | null>(() => {
    try {
      const id = localStorage.getItem(chatKey);
      return id ? { id, step: localStorage.getItem(`${chatKey}:step`) === 'merge' ? 'merge' : 'freeze',
        auditId: localStorage.getItem(`${chatKey}:audit`) ?? undefined } : null;
    } catch { return null; }
  });
  const [pendingInput, setPendingInput] = useState<SessionPausedAction>();
  const [answeredInput, setAnsweredInput] = useState<string>();
  const [auditSummary, setAuditSummary] = useState<{ auditId: string; text: string }>();
  useEffect(() => {
    if (!active || !coordinator) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        if (document.visibilityState === 'hidden') return;
        const result = await getRuntimeAPI().getChat(coordinator.id, employeeId,
          { includeMessages: Boolean(coordinator.auditId), includeToolExecutions: false, messageLimit: 30 }, deviceId ?? null,
          { fresh: true, revalidateAuthorization: true, timeoutMs: 5000 });
        if (!current) return;
        const chat = (result.conversation ?? result.chat) as SessionConversation | undefined;
        const scopedChat = result.success !== false && chat?.id === coordinator.id && chat.employeeId === employeeId &&
          (!deviceId || chat.sessionContext?.deviceId === deviceId) ? chat : undefined;
        setPendingInput(getPendingNativeInput(scopedChat?.pausedAction, coordinator.id, employeeId));
        const auditId = coordinator.auditId;
        if (scopedChat && auditId) {
          const prefix = `Freeze resource audit ${auditId}: `;
          const report = scopedChat.messages?.filter(message => message.role === 'assistant')
            .flatMap(message => message.content?.split('\n') ?? [])
            .filter(line => line.startsWith(prefix)).at(-1)?.slice(prefix.length).trim();
          if (report) setAuditSummary({ auditId, text: report });
        } else {
          setAuditSummary(undefined);
        }
      } catch { if (current) setPendingInput(undefined); }
      finally { if (current) timer = setTimeout(() => void refresh(), 5000); }
    };
    void refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [active, coordinator, deviceId, employeeId]);
  const remember = (id: string, step: 'freeze' | 'merge', auditId?: string) => {
    setPendingInput(undefined);
    setCoordinator({ id, step, auditId });
    try {
      localStorage.setItem(chatKey, id);
      localStorage.setItem(`${chatKey}:step`, step);
      if (auditId) localStorage.setItem(`${chatKey}:audit`, auditId);
      else localStorage.removeItem(`${chatKey}:audit`);
    } catch { /* Storage can be unavailable. */ }
  };
  const mergeChat = async (message: string, step: 'freeze' | 'merge', auditId?: string) => {
    const existing = coordinator?.id;
    if (existing) {
      try {
        const reply = await p1_chatTools.chat({ action: 'send_message', employee_id: employeeId, session_id: existing, message, completion_mode: 'queued' } as unknown as Parameters<typeof p1_chatTools.chat>[0],
          'Continue the project merge chat', { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false });
        if (!reply.success) throw Error(reply.error ? String(reply.error) : 'The merge chat did not take the message.');
        remember(existing, step, auditId ?? coordinator?.auditId);
        useChatCompanionPageStore.getState().setPage(existing, 'projects', new URLSearchParams(window.location.search).get('view'));
        navigateToRemoteScopedChatSession(existing, { mode: 'text', employeeId, deviceId: deviceId ?? null,
          fullScreen: true });
        return;
      } catch { try { window.localStorage.removeItem(chatKey); } catch { /* Start a new chat below. */ } }
    }
    await projectChat(message, sessionId => remember(sessionId, step, auditId));
  };
  // Each freeze starts a fresh Oncall chat; the merge step then continues that same chat.
  const freeze = () => run('freeze', () => {
    const auditId = crypto.randomUUID();
    return projectChat(freezeMessage(path, auditId), sessionId => remember(sessionId, 'freeze', auditId));
  });
  const question = (waitingStep: 'freeze' | 'merge') => {
    if (coordinator?.step !== waitingStep || pendingInput?.sessionId !== coordinator.id ||
      !pendingInput.userInputRequest || pendingInput.id === answeredInput) return null;
    return <div className="w-full sm:pl-9">
      <NativeUserInputCard key={pendingInput.id} request={pendingInput.userInputRequest} answerInPlace
        onAnswer={async answers => {
          await submitNativeInputAnswer(pendingInput, answers, deviceId ?? null);
          setAnsweredInput(pendingInput.id);
        }} />
    </div>;
  };
  const label = (key: string, idle: string) => busy === key ? 'Starting…' : started.has(key) ? 'Started' : idle;
  const icon = (key: string, Idle: typeof Play) => started.has(key) && busy !== key ? <Check size={14} aria-hidden="true" /> : <Idle size={14} aria-hidden="true" />;
  const step = (number: number, title: string, text: string) => <div className="flex min-w-0 flex-1 basis-60 gap-3">
    <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--aglit-color-raised)] text-xs font-semibold">{number}</span>
    <div className="min-w-0"><h3 className="text-sm font-semibold">{title}</h3><p className="text-xs text-[var(--aglit-color-secondary)]">{text}</p></div>
  </div>;
  return <section aria-label="Merge features" className="space-y-3 rounded-2xl border border-[var(--aglit-color-border)] p-4">
    <h2 className="flex items-center gap-2 text-sm font-semibold"><GitMerge size={15} aria-hidden="true" />Merge features</h2>
    <ol className="space-y-4">
      <li className="flex flex-wrap items-center gap-3">
        {step(1, 'Freeze code & sync from base branch', 'Oncall asks project chats to commit, push and wait, then syncs the integration branch from the base branch and reports whether it’s ready for review.')}
        <button type="button" className={action} disabled={Boolean(busy)} onClick={() => void freeze()}>{icon('freeze', Play)}{label('freeze', 'Start code freeze')}</button>
        {question('freeze')}
        {auditSummary && auditSummary.auditId === coordinator?.auditId && <div className="w-full min-w-0 text-xs sm:pl-9">
          <h4 className="font-semibold">Resource cleanup</h4>
          <p className="break-words text-[var(--aglit-color-secondary)]">{auditSummary.text}</p>
        </div>}
      </li>
      <li className="space-y-3">
        {step(2, 'Review and verify', 'Read each feature here and leave feedback on any line. Use Demonstrate in a feature to start a chat that shows it working.')}
        {active && review && <div className="min-w-0">{review}</div>}
      </li>
      <li className="flex flex-wrap items-center gap-3">
        {step(3, 'Merge and resume', 'When the review looks right, this tells the same Oncall chat to merge and to let the other chats continue.')}
        <button type="button" className={action} disabled={Boolean(busy)} onClick={() => void run('merge', () => mergeChat(mergeMessage(path), 'merge'))}>{icon('merge', GitMerge)}{label('merge', 'Looks good to merge')}</button>
        {question('merge')}
      </li>
    </ol>
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
  </section>;
}
