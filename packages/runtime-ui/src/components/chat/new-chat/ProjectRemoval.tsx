// Project page Setup tab: "Remove project". It calls the same removal as
// Teams → Projects (p1_system remove_project), which only takes the
// project out of Aglit's registry: no file is deleted on any computer.
// Before asking, it reads the project computer for running chats and for
// uncommitted Git changes, and refuses or asks for an explicit tick.
import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { p1_systemTools } from '../../../generated/tool-client';
import { executeTool } from '../../../hooks/useToolsAPI';
import { Dialog } from '../../Dialog';
import { ActionResultLine, type ActionOutcome } from '../../notifications/ActionResultLine';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../../api/runtime-api';

type Props = { employeeId: string; deviceId?: string; teamId?: string; path: string; name: string };
// uncommitted: files Git reports as changed or new; null when the project computer could not count them (unknown says why).
type Checked = { uncommitted: number | null; unknown?: string };

const plain = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--aglit-color-border)] px-4 text-sm font-medium text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-60';
const danger = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--aglit-color-danger)] px-4 text-sm font-semibold text-white hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const refusal = (message: string, code: string) => Object.assign(new Error(message), { code });
const reasonOf = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure ?? ''))
  .replace(/^.*?Error:\s*/, '').replace(/\s*\[Tool Execution ID: [^\]]+\]\s*$/u, '').slice(0, 300);
const ownerOnly = /Only the computer owner/i;
const files = (count: number) => `${count} file${count === 1 ? '' : 's'}`;

export function ProjectRemoval({ employeeId, deviceId, teamId, path, name }: Props) {
  const [phase, setPhase] = useState<'idle' | 'checking' | 'confirm' | 'removing' | 'done'>('idle');
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);
  const [checked, setChecked] = useState<Checked>();
  const [keepUncommitted, setKeepUncommitted] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const read = async (action: string, reason: string, extra: Record<string, unknown> = {}) => {
    const reply = await p1_systemTools.system({ action, employee_id: employeeId, path, ...(teamId ? { team_id: teamId } : {}), ...extra } as Parameters<typeof p1_systemTools.system>[0],
      reason, { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false });
    if (!reply.success) throw Error(reasonOf(reply.error) || 'The project computer did not answer.');
    return reply.data as Record<string, unknown> | undefined;
  };
  const fail = (failure: unknown) => {
    if (!mounted.current) return;
    const code = (failure as { code?: unknown } | null)?.code;
    setOutcome({ action: 'remove-project', result: 'failed', code: typeof code === 'string' ? code : undefined,
      message: `Not removed: ${reasonOf(failure) || 'the project computer did not answer.'}` });
    setPhase('idle');
  };

  // Step 1: what must stop a removal is read from the project computer before the dialog opens.
  const check = async () => {
    if (phase !== 'idle') return;
    setPhase('checking');
    setKeepUncommitted(false);
    setOutcome({ action: 'remove-project', result: 'pending', message: `Checking ${name} for running chats and uncommitted changes…` });
    try {
      let chats: Array<{ state?: string }>;
      try {
        const data = await read('list_project_chats', 'Check for running chats before removing a project', { since_hours: 168 });
        chats = (data?.project_chats as { chats?: Array<{ state?: string }> } | undefined)?.chats ?? [];
      } catch (failure) {
        if (ownerOnly.test(reasonOf(failure))) throw refusal('only the owner of this computer can remove its projects.', 'not_owner');
        throw refusal(`could not check for running chats (${reasonOf(failure)}). Try again.`, 'check_failed');
      }
      const running = chats.filter(chat => chat.state === 'running' || chat.state === 'awaiting_input').length;
      if (running) throw refusal(`${running} chat${running === 1 ? ' or task is' : 's or tasks are'} still working in this project. Stop ${running === 1 ? 'it' : 'them'} or wait until ${running === 1 ? 'it finishes' : 'they finish'}.`, 'chats_running');
      let next: Checked;
      try {
        const data = await read('inspect_dev_swarm_checkout', 'Check for uncommitted changes before removing a project');
        const count = (data?.checkout_status as { local_changes?: unknown } | undefined)?.local_changes;
        if (typeof count !== 'number') throw Error('the project computer did not report its Git status');
        next = { uncommitted: count };
      } catch (failure) {
        const reason = reasonOf(failure);
        if (ownerOnly.test(reason)) throw refusal('only the owner of this computer can remove its projects.', 'not_owner');
        // A folder without Git has nothing uncommitted; any other unreadable checkout needs an explicit tick.
        next = /not a git (repository|checkout)/i.test(reason) ? { uncommitted: 0 } : { uncommitted: null, unknown: reason.replace(/[.\s]+$/, '') };
      }
      if (!mounted.current) return;
      setChecked(next);
      setOutcome(null);
      setPhase('confirm');
    } catch (failure) { fail(failure); }
  };

  // Step 2: the same call Teams → Projects makes, then the registry is read back.
  const remove = async () => {
    if (phase !== 'confirm' || !checked || checked.uncommitted !== 0 && !keepUncommitted) return;
    setPhase('removing');
    setOutcome({ action: 'remove-project', result: 'pending', message: `Removing ${name}…` });
    try {
      const run = (team?: string) => executeTool({ toolName: 'p1_system', employeeId, deviceId,
        args: { action: 'remove_project', employee_id: employeeId, ...(team ? { team_id: team } : {}), path },
        persistExecution: true, x_aglit_ai_tool_reason: 'Remove the selected project' });
      let result = await run(teamId);
      // A personal project is registered without a team even when the selected computer is in one.
      if (teamId && !result.success && /registered project (is unavailable )?in this (account and )?team/i.test(String(result.error ?? ''))) result = await run();
      if (result.deferred) throw refusal('the removal is waiting for approval on the project computer.', 'approval_pending');
      const data = result.data as { success?: unknown; project_id?: unknown } | undefined;
      if (!result.success || result.isError || !data || data.success !== true) {
        const reason = reasonOf(result.error);
        if (ownerOnly.test(reason)) throw refusal('only the owner of this computer can remove its projects.', 'not_owner');
        throw refusal(reason || 'the removal could not be confirmed.', 'remove_failed');
      }
      if (typeof data.project_id === 'string') {
        const catalog = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_ACCOUNT_FOLDER_CATALOG, {
          input: {}, cache: 'no-store', signal: AbortSignal.timeout(15000),
        }).catch(() => undefined);
        if (catalog?.groups.some(group => group.id === data.project_id && group.team_id && !group.deleted)) throw refusal('the project is still in the account registry. Try again.', 'still_registered');
      }
      if (!mounted.current) return;
      setOutcome({ action: 'remove-project', result: 'ok', message: `Removed ${name} from Aglit. No files were deleted.` });
      setPhase('done');
      // The page reloads its project list and moves to another project, or to the empty state.
      window.dispatchEvent(new Event('aglit-projects-changed'));
    } catch (failure) { fail(failure); }
  };

  const busy = phase === 'checking' || phase === 'removing';
  const uncommitted = checked ? checked.uncommitted : 0;
  return <section aria-labelledby="project-removal-title" data-project-removal="" className="mt-10 space-y-2 border-t border-[var(--aglit-color-border)] pb-10 pt-6 text-xs">
    <h2 id="project-removal-title" className="text-sm font-semibold">Remove project</h2>
    <p className="max-w-2xl text-[var(--aglit-color-secondary)]">Takes {name} out of Aglit on every computer. No files are deleted.</p>
    <button type="button" data-action="remove-project" className={plain} disabled={phase !== 'idle'} aria-busy={busy} onClick={() => void check()}>
      {busy && <Loader2 size={15} aria-hidden="true" className="animate-spin" />}
      {phase === 'checking' ? 'Checking…' : phase === 'removing' ? 'Removing…' : phase === 'done' ? 'Removed' : 'Remove project'}
    </button>
    <ActionResultLine outcome={outcome} deviceId={deviceId} className="max-w-2xl" />
    {phase === 'confirm' && checked && <Dialog isOpen onClose={() => setPhase('idle')} title={`Remove ${name}?`} maxWidth="md">
      <div data-project-removal-dialog="" className="space-y-3 text-sm leading-relaxed text-[var(--aglit-color-text)]">
        <p><strong className="break-words">{name}</strong> will be taken out of Aglit. It disappears from Projects on every computer, and employees can no longer open it.</p>
        <p><strong>No files are deleted.</strong> The folder stays on its home computer exactly as it is now:</p>
        <p className="break-all rounded-md bg-[var(--aglit-color-raised)] px-2 py-1.5 font-mono text-xs">{path}</p>
        <p>Copies that other computers already hold stay there too. Aglit stops connecting them, and it cannot delete them for you.</p>
        <p>Chats that used this project keep their history. Chats on other computers can no longer open its files.</p>
        {uncommitted !== 0 && <div className="space-y-2 rounded-lg border border-[var(--aglit-color-danger)] p-3">
          <p>{uncommitted === null ? `Aglit could not count uncommitted Git changes in this folder (${checked.unknown || 'no answer'}). If it has any, they` : `${files(uncommitted)} in this folder ${uncommitted === 1 ? 'has' : 'have'} changes that are not committed to Git. They`} are not deleted, but after removal the folder on its home computer is the only place they exist.</p>
          <label className="flex min-h-11 cursor-pointer items-start gap-2">
            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={keepUncommitted} onChange={event => setKeepUncommitted(event.target.checked)} />
            <span>Remove anyway and leave {uncommitted === null ? 'any uncommitted changes' : `the ${files(uncommitted)} with uncommitted changes`} only in that folder</span>
          </label>
        </div>}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button type="button" className={plain} onClick={() => setPhase('idle')}>Cancel</button>
          <button type="button" data-action="confirm-remove-project" className={danger} disabled={uncommitted !== 0 && !keepUncommitted} onClick={() => void remove()}>Remove project</button>
        </div>
      </div>
    </Dialog>}
  </section>;
}
