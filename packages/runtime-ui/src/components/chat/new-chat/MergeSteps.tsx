// Project page Review tab: "Merge features" as three steps. 1. A chat asks the project's
// chats to freeze (commit, push, then wait). 2. Review the code below. 3. Verify each
// feature with a one-click chat that demonstrates it. Nothing is locked or merged here.
import { useState } from 'react';
import { Check, GitMerge, Play, ScanEye } from 'lucide-react';
import { MergeCoordinatorUnsupported, startMergeCoordinator } from './mergeCoordinator';

export type ReviewFeature = { title: string; overview: string; files: { path: string }[] };
type Props = {
  employeeId: string; deviceId?: string; teamId?: string; path: string;
  features: ReviewFeature[] | null;
  onStartProjectChat?(path: string, message: string): Promise<void>;
};

const action = 'inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full border border-[var(--aglit-color-border)] px-3 text-sm font-medium hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

// Computers whose Aglit predates the coordinator action get the same steps as a plain project chat.
function freezeMessage(path: string) {
  return [
    `Start a code freeze for the project checkout at ${path} so its features can be merged. Nothing is locked: the project's chats cooperate when you ask them.`,
    '1. Find every chat that worked in this project in the last 24 hours (p1_system list_project_chats with this path if it is available, otherwise p1_chat list and keep the chats whose working directory is this project). Skip this chat.',
    '2. Ask each one, with p1_chat queue_message for a running chat or send_message with completion_mode=finalized for an idle one: "Code freeze: get your work for this project into a mergeable state now. Commit your own paths with node scripts/dev/commit-owned-paths.cjs (Guide block required) and push them to the integration branch. Then reply READY with your commit SHAs, or BLOCKED with the reason, and make no further edits in this project until you are told to continue."',
    '3. Collect replies for up to 30 minutes, then report READY, BLOCKED and unresponsive chats and any leftover local changes. The next step is the Review tab of the Projects page.',
    '4. When I say the merge is done, tell every chat you asked to sync from the base branch and continue.',
    'Do not merge, push to the base branch, deploy or change pipelines yourself. Do not stop, pause or delete other chats.',
  ].join('\n\n');
}

function demoMessage(path: string, feature: ReviewFeature) {
  return [
    `Demonstrate the feature "${feature.title}" from the project checkout at ${path}, so I can verify it before merging.`,
    feature.overview ? `What it should do:\n${feature.overview}` : '',
    feature.files.length ? `Changed files:\n${feature.files.slice(0, 30).map(file => `- ${file.path}`).join('\n')}` : '',
    'Run it where it really runs (the Staging app, the web console, a simulator or the device it targets) and show me it working with screenshots or a short recording, step by step. If it is not deployed where you can reach it, say what is missing instead of building or deploying it. Do not edit, commit or push anything.',
  ].filter(Boolean).join('\n\n');
}

export function MergeSteps({ employeeId, deviceId, teamId, path, features, onStartProjectChat }: Props) {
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
  const projectChat = (message: string) => {
    if (!onStartProjectChat) throw Error('Open this project on the Projects page to start its chats.');
    return onStartProjectChat(path, message);
  };
  const freeze = () => run('freeze', async () => {
    try { await startMergeCoordinator({ employeeId, deviceId, teamId, path }); }
    catch (failure) {
      // Whatever stopped the coordinator (an older Aglit, an approval it could not ask for),
      // the same steps still work as a plain project chat.
      if (!(failure instanceof MergeCoordinatorUnsupported) && !onStartProjectChat) throw failure;
      await projectChat(freezeMessage(path));
    }
  });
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
      </li>
      <li className="flex flex-wrap items-center gap-3">
        {step(2, 'Review the code', 'Read the changes below, feature by feature, and leave feedback on any line.')}
        <button type="button" className={action} onClick={() => document.getElementById('project-review-changes')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
          <ScanEye size={14} aria-hidden="true" />Go to changes</button>
      </li>
      <li className="space-y-2">
        {step(3, 'Verify features', 'Start a chat that demonstrates each feature where it runs.')}
        {features === null && <p role="status" className="pl-9 text-xs text-[var(--aglit-color-secondary)]">Loading features…</p>}
        {features?.length === 0 && <p className="pl-9 text-xs text-[var(--aglit-color-secondary)]">No feature chapters were published for these changes.</p>}
        {!!features?.length && <ul className="space-y-1 pl-9">
          {features.map(feature => { const key = 'demo:' + feature.title; return <li key={key} className="flex min-h-11 flex-wrap items-center gap-2 rounded-lg px-2 hover:bg-[var(--aglit-color-raised)]">
            <span className="min-w-0 flex-1 truncate text-sm">{feature.title}</span>
            <button type="button" className={action} disabled={Boolean(busy)} aria-label={`Demonstrate ${feature.title}`}
              onClick={() => void run(key, () => projectChat(demoMessage(path, feature)))}>{icon(key, Play)}{label(key, 'Demonstrate')}</button>
          </li>; })}
        </ul>}
      </li>
    </ol>
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
  </section>;
}
