// Project page Review tab: "Merge features" as four steps. 1. A chat asks the project's
// chats to freeze (commit, push, then wait). 2. Sync the checkout from the base branch.
// 3. Review the code below and verify each feature with a one-click chat that demonstrates
// it. 4. A chat merges and tells the other chats to resume. Nothing is locked.
import { type ReactNode, useEffect, useState } from 'react';
import type { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { Check, GitMerge, Play } from 'lucide-react';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { p1_chatTools } from '../../../generated/tool-client';
import { navigateToRemoteScopedChatSession } from '../../../utils/remoteScopedNavigation';
import { NativeUserInputCard } from '../NativeUserInputCard';
import { getPendingNativeInput, submitNativeInputAnswer } from '../nativeUserInputReply';

export type ReviewFeature = { title: string; overview: string; files: { path: string }[] };
type Props = {
  employeeId: string; deviceId?: string; teamId?: string; path: string;
  /** Step 2: the checkout status with its sync action. */
  sync?: ReactNode;
  /** Step 3: the review itself, so the page reads straight down from the freeze. */
  review?: ReactNode;
  active: boolean;
  onStartProjectChat?(path: string, message: string, title?: string, onStarted?: (sessionId: string) => void): Promise<void>;
};

const action = 'inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full border border-[var(--aglit-color-border)] px-3 text-sm font-medium hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

// The merge chat is a plain project chat, not a task, so it skips goals and checklists,
// and one chat per project is reused so it stays easy to find.
const NOT_A_TASK = 'This is coordination, not a task. Do not create or update a goal, a task or a to-do checklist, and do not mark anything complete or ask for a review. Do the steps and report in plain messages.';
function freezeMessage(path: string) {
  return [
    `Start a code freeze for the project checkout at ${path} so its features can be merged. Nothing is locked: the project's chats cooperate when you ask them.`,
    NOT_A_TASK,
    '1. Find every chat that worked in this project in the last 24 hours (p1_system list_project_chats with this path if it is available, otherwise p1_chat list and keep the chats whose working directory is this project). Skip this chat.',
    '2. Ask each one, with p1_chat queue_message for a running chat or send_message with completion_mode=queued for an idle one (never wait for a chat to finish inside the send; with many chats that fails): "Code freeze: get your work for this project into a mergeable state now. Commit your own paths with node scripts/dev/commit-owned-paths.cjs (Guide block required) and push them to the integration branch. Then reply READY with your commit SHAs, or BLOCKED with the reason, and make no further edits in this project until you are told to continue."',
    '3. Collect replies for up to 30 minutes by reading the chats (p1_chat get), a few minutes apart. A send that returned an error may still have been delivered: check that chat\u2019s history before sending again. Each time you check, list the project chats again and send the same request to any chat that started after your first list. Then report READY, BLOCKED and unresponsive chats and any leftover local changes. The next step is the Review tab of the Projects page.',
    '4. When I ask you to merge, follow the merge steps I send. When I say to resume without merging, tell every chat you asked to continue.',
    'Do not merge or push to the base branch until I ask. Do not deploy or change pipelines. Do not stop, pause or delete other chats.',
  ].join('\n\n');
}

function mergeMessage(path: string) {
  return [
    `Looks good to merge. The features in the project checkout at ${path} are reviewed and verified. Merge them, then let the project's other chats resume.`,
    NOT_A_TASK,
    '1. Check first (p1_system inspect_dev_swarm_checkout with this path if it is available, otherwise git status and git log against the base branch). If uncommitted changes or unpublished commits remain, list them with the chats they likely belong to and ask me before going on. Never commit another chat\u2019s files.',
    '2. Merge the reviewed integration branch into the base branch: p1_system check_dev_swarm_range then merge_dev_swarm_range with this path if they are available, otherwise this project\u2019s own documented merge procedure. Never force-push, rebase or rewrite published history. If the merge or its checks fail, stop and report what failed.',
    '3. Tell every chat that worked in this project in the last 24 hours, including any that started during the freeze (p1_system list_project_chats with this path, otherwise p1_chat list; skip this chat). Use p1_chat queue_message for a running chat or send_message with completion_mode=queued for an idle one: "Merge coordinator: the merge is done at <commit>. Sync from the base branch, then continue your work."',
    '4. Report the merge commit, what it contained and which chats you told. Do not deploy or change pipelines.',
  ].join('\n\n');
}

export function demoMessage(path: string, feature: ReviewFeature) {
  return [
    `Demonstrate the feature "${feature.title}" from the project checkout at ${path}, so I can verify it before merging.`,
    feature.overview ? `What it should do:\n${feature.overview}` : '',
    feature.files.length ? `Changed files:\n${feature.files.slice(0, 30).map(file => `- ${file.path}`).join('\n')}` : '',
    'Run it where it really runs (the Staging app, the web console, a simulator or the device it targets) and show me it working with screenshots or a short recording, step by step. If it is not deployed where you can reach it, say what is missing instead of building or deploying it. Do not edit, commit or push anything.',
  ].filter(Boolean).join('\n\n');
}

export function MergeSteps({ employeeId, deviceId, path, sync, review, active, onStartProjectChat }: Props) {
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
  const projectChat = (message: string, onStarted: (sessionId: string) => void) => {
    if (!onStartProjectChat) throw Error('Open this project on the Projects page to start its chats.');
    return onStartProjectChat(path, message, 'Merge features', onStarted);
  };
  // Freeze and merge go to the same chat for this project; a new one starts if that chat
  // cannot take the message. Whichever employee the page is on runs it.
  const chatKey = `aglit.merge-chat:${deviceId ?? ''}:${employeeId}:${path}`;
  const [coordinator, setCoordinator] = useState<{ id: string; step: 'freeze' | 'merge' } | null>(() => {
    try {
      const id = localStorage.getItem(chatKey);
      return id ? { id, step: localStorage.getItem(`${chatKey}:step`) === 'merge' ? 'merge' : 'freeze' } : null;
    } catch { return null; }
  });
  const [pendingInput, setPendingInput] = useState<SessionPausedAction>();
  const [answeredInput, setAnsweredInput] = useState<string>();
  useEffect(() => {
    if (!active || !coordinator) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        if (document.visibilityState === 'hidden') return;
        const result = await getRuntimeAPI().getChat(coordinator.id, employeeId,
          { includeMessages: false, includeToolExecutions: false }, deviceId ?? null,
          { fresh: true, revalidateAuthorization: true, timeoutMs: 5000 });
        if (!current) return;
        const chat = (result.conversation ?? result.chat) as SessionConversation | undefined;
        setPendingInput(result.success !== false && chat?.id === coordinator.id && chat.employeeId === employeeId &&
          (!deviceId || chat.sessionContext?.deviceId === deviceId)
          ? getPendingNativeInput(chat.pausedAction, coordinator.id, employeeId) : undefined);
      } catch { if (current) setPendingInput(undefined); }
      finally { if (current) timer = setTimeout(() => void refresh(), 5000); }
    };
    void refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [active, coordinator, deviceId, employeeId]);
  const remember = (id: string, step: 'freeze' | 'merge') => {
    setPendingInput(undefined);
    setCoordinator({ id, step });
    try { localStorage.setItem(chatKey, id); localStorage.setItem(`${chatKey}:step`, step); } catch { /* Storage can be unavailable. */ }
  };
  const mergeChat = async (message: string, step: 'freeze' | 'merge') => {
    const existing = coordinator?.id;
    if (existing) {
      try {
        const reply = await p1_chatTools.chat({ action: 'send_message', employee_id: employeeId, session_id: existing, message, completion_mode: 'queued' } as unknown as Parameters<typeof p1_chatTools.chat>[0],
          'Continue the project merge chat', { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false });
        if (!reply.success) throw Error(reply.error ? String(reply.error) : 'The merge chat did not take the message.');
        remember(existing, step);
        navigateToRemoteScopedChatSession(existing, { mode: 'text', employeeId, deviceId: deviceId ?? null,
          fullScreen: /^\/projects\/*$/.test(window.location.pathname) });
        return;
      } catch { try { window.localStorage.removeItem(chatKey); } catch { /* Start a new chat below. */ } }
    }
    await projectChat(message, sessionId => remember(sessionId, step));
  };
  const freeze = () => run('freeze', () => mergeChat(freezeMessage(path), 'freeze'));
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
        {step(1, 'Freeze code', 'A chat asks every chat in this project to commit, push and wait, then reports who is ready.')}
        <button type="button" className={action} disabled={Boolean(busy)} onClick={() => void freeze()}>{icon('freeze', Play)}{label('freeze', 'Start code freeze chat')}</button>
        {question('freeze')}
      </li>
      {sync && <li className="space-y-2">
        {step(2, 'Sync from the base branch', 'Bring in what has already merged, so the review shows only new work.')}
        <div className="sm:pl-9">{sync}</div>
      </li>}
      <li className="space-y-3">
        {step(sync ? 3 : 2, 'Review and verify', 'Read each feature here and leave feedback on any line. Use Demonstrate in a feature to start a chat that shows it working.')}
        {review && <div className="min-w-0">{review}</div>}
      </li>
      <li className="flex flex-wrap items-center gap-3">
        {step(sync ? 4 : 3, 'Merge and resume', 'When the review looks right, this tells the same chat to merge and to let the other chats continue.')}
        <button type="button" className={action} disabled={Boolean(busy)} onClick={() => void run('merge', () => mergeChat(mergeMessage(path), 'merge'))}>{icon('merge', GitMerge)}{label('merge', 'Looks good to merge')}</button>
        {question('merge')}
      </li>
    </ol>
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
  </section>;
}
