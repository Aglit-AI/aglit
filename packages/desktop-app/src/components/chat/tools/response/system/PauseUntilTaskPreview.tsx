import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, PauseCircle, Play, XCircle } from 'lucide-react';

import { tools } from '@/generated/tool-client';
import { useRemoteScopeStore } from '@/stores/remoteScopeStore';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

type PauseOutput = {
  success?: boolean;
  task_id?: string;
  run_id?: string;
  task_name?: string;
  ticket_id?: string;
  reason?: string;
  condition_label?: string;
};
type PauseRuntime = {
  status: string;
  wait_reason?: string | null;
  wait_condition?: Record<string, unknown> | null;
  condition_label?: string | null;
};
type Props = ToolResponseProps & {
  response: boolean;
  agentId?: string | null;
  sessionId?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
};
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** A pause is durable task state, not a new identity or an approval request. */
export const PauseUntilTaskPreview = memo(({ args, result, _meta, isError, response, agentId, sessionId, workspaceId, deviceId }: Props) => {
  const output = response ? extractTypedOutput<PauseOutput>(result, _meta) : null;
  const taskId = text(output?.task_id) ?? text(args.task_id);
  const runId = text(output?.run_id) ?? text(args.run_id);
  const employeeId = text(args.employee_id);
  const scope = useRemoteScopeStore();
  const explicitWorkspaceId = workspaceId || scope.workspaceId || undefined;
  const explicitDeviceId = deviceId || scope.deviceId || undefined;
  const canRead = response && !isError && !!taskId && !!runId && !!agentId && !!sessionId &&
    (!scope.enabled || (scope.authReady && !!explicitWorkspaceId && !!explicitDeviceId));
  const [current, setCurrent] = useState<PauseRuntime | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const [visible, setVisible] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (!canRead || busy.current) return;
    const atGeneration = generation.current;
    busy.current = true;
    try {
      const result = await tools.p1_task({
        action: 'get_run', taskId: taskId!, runId: runId!,
        ...(employeeId ? { employee_id: employeeId } : {}),
        ...(explicitWorkspaceId ? { workspaceId: explicitWorkspaceId } : {}),
      }, 'UI: Check whether the task is still paused', {
        agentId: agentId!, sessionId: sessionId!, workspaceId: explicitWorkspaceId, deviceId: explicitDeviceId,
        userInitiated: false, hiddenFromConversation: true, persistExecution: false,
      });
      if (!mounted.current || atGeneration !== generation.current) return;
      const data = result.data as unknown as { taskId?: string; durable_state?: PauseRuntime } | undefined;
      const live = data?.durable_state;
      if (!result.success || !live || data?.taskId !== taskId) {
        setCurrent(null);
        return;
      }
      setCurrent(live);
    } catch {
      if (mounted.current && atGeneration === generation.current) setCurrent(null);
    } finally { busy.current = false; }
  }, [canRead, taskId, runId, employeeId, agentId, sessionId, explicitWorkspaceId, explicitDeviceId]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; };
  }, []);
  useEffect(() => {
    generation.current += 1;
    setCurrent(null);
    setError(null);
  }, [taskId, runId, agentId, sessionId, explicitWorkspaceId, explicitDeviceId, employeeId]);
  useEffect(() => {
    if (!card.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)));
    observer.observe(card.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!canRead || !visible) return;
    const update = () => { if (document.visibilityState === 'visible') void refresh(); };
    update();
    const interval = window.setInterval(update, 30_000);
    document.addEventListener('visibilitychange', update);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', update); };
  }, [canRead, visible, refresh]);

  const paused = (current?.status === 'waiting' && !!current.wait_condition) || current?.status === 'paused';
  const failed = !!isError || output?.success === false;
  const heading = failed ? 'Could not pause task' : !response ? 'Pause task until' :
    paused ? text(current?.condition_label) ? 'Paused until' : 'Task paused' : current ? 'Pause ended' : 'Pause recorded';
  const reason = text(current?.wait_reason) ?? text(output?.reason) ?? text(args.reason);
  const until = current ? text(current.condition_label) : text(output?.condition_label);
  const title = text(output?.task_name);

  const resume = async () => {
    if (!canRead || !paused || resuming) return;
    setResuming(true);
    setError(null);
    try {
      const result = await tools.p1_task({
        action: 'resume', task_id: taskId!, run_id: runId!,
        ...(employeeId ? { employee_id: employeeId } : {}),
      }, 'UI: Resume the paused task', {
        agentId: agentId!, sessionId: sessionId!, workspaceId: explicitWorkspaceId, deviceId: explicitDeviceId,
        userInitiated: true, hiddenFromConversation: false, persistExecution: true,
      });
      if (!result.success) throw new Error('The task could not be resumed.');
      if (mounted.current) { setCurrent(null); await refresh(); }
    } catch {
      if (mounted.current) setError('Could not confirm resume. Check the task’s current status before retrying.');
    } finally { if (mounted.current) setResuming(false); }
  };

  return (
    <div ref={card} className="space-y-2 rounded-lg border border-border bg-muted/20 p-3 text-foreground" data-task-pause-preview>
      <div className="flex items-center gap-2 text-xs font-medium">
        {failed ? <XCircle size={15} aria-hidden /> : <PauseCircle size={15} aria-hidden />}
        <span>{heading}</span>
      </div>
      {title ? <div className="break-words text-sm font-medium">{title}</div> : null}
      {until ? <div className="break-words text-xs">{until}</div> : null}
      {reason ? <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">{reason}</p> : null}
      {response && !failed && !current ? <p className="text-[11px] text-muted-foreground">Recorded pause · current status not confirmed</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {taskId && !scope.enabled && !employeeId ? <a href={`/tasks/${encodeURIComponent(taskId)}`} className="text-xs underline underline-offset-2" onClick={event => event.stopPropagation()}>
          {text(output?.ticket_id) ? `Open ${output!.ticket_id}` : 'Open task'}
        </a> : null}
        {paused && canRead ? <button type="button" disabled={resuming} onClick={event => { event.stopPropagation(); void resume(); }}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50">
          {resuming ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Play size={12} aria-hidden />}
          {resuming ? 'Resuming…' : 'Resume task'}
        </button> : null}
      </div>
      {error ? <p role="status" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
});
PauseUntilTaskPreview.displayName = 'PauseUntilTaskPreview';
