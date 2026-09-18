// Library integration with lh-harness 0.1.7. Keep this embedded so packaged API
// builds carry the adapter without depending on a source-tree Python file.
export const LONG_HORIZON_BOOTSTRAP = String.raw`
import asyncio, json, os, signal, sys, time
from pathlib import Path
try:
    from importlib.metadata import version
    if version('lh-harness') != '0.1.7':
        raise RuntimeError('Install the pinned lh-harness==0.1.7 runtime')
    from lh_harness.manager import run
    from lh_harness.types import EpisodeBudget, EpisodeResult, HarnessConfig
    from lh_harness.environment.local import LocalEnvironment
except Exception as exc:
    print(json.dumps({'type': 'error', 'message': str(exc)}), flush=True)
    sys.exit(1)

spec = json.loads(Path(sys.argv[1]).read_text())
root = Path(spec['root'])
children = set()

def emit(event):
    print(json.dumps(event), flush=True)

async def stop_child(child):
    if child.returncode is not None:
        return
    try:
        if os.name != 'nt':
            os.killpg(child.pid, signal.SIGTERM)
        else:
            child.terminate()
    except ProcessLookupError:
        pass
    try:
        await asyncio.wait_for(child.wait(), 5)
    except asyncio.TimeoutError:
        try:
            if os.name != 'nt':
                os.killpg(child.pid, signal.SIGKILL)
            else:
                child.kill()
        except ProcessLookupError:
            pass
        await child.wait()

# Adapt the pinned upstream role instruction itself, rather than appending a
# contradictory permission after its blanket manager prohibition.
def adapt_role_prompt(role, prompt):
    if role == 'manager':
        upstream = ('You are the LongHorizon-Harness manager agent. Your only responsibilities are task decomposition and next-step scheduling. '
                    'You must not execute the task, modify files, operate the GUI, or run commands to advance it.')
        replacement = ('You are the LongHorizon-Harness manager agent. Your responsibilities are task decomposition, next-step scheduling, '
                       'and narrowly scoped Aglit checklist administration and factual progress communication. '
                       'You may directly inspect read-only evidence, call p1_system/speak, inspect p1_todo/view, and create feature-level todos with p1_todo/add. '
                       'These planning actions are permitted exceptions; they are not executor implementation. '
                       'When an initial acknowledgement is required, call speak before other tools in the first manager episode. '
                       'Inspect existing todos and create missing, non-duplicate feature outcomes directly in this manager episode before scheduling implementation. '
                       'Checklist creation may use the original request and current read-only todo state without a prerequisite executor/auditor round. '
                       'Do not delegate checklist creation or ask an executor to operate under manager authority; its actual role does not change. '
                       'Your checklist changes remain unaudited until an auditor inspects them. '
                       'You must not implement the deliverable, modify task files, operate the GUI, run task commands, mark todos done, or deliver the final user reply.')
        if not prompt.startswith(upstream):
            raise RuntimeError('Pinned upstream manager instruction changed; reconcile role permissions before running')
        prompt = replacement + prompt[len(upstream):]
    elif role == 'auditor':
        prompt = ('Aglit auditor scope: production artifacts and GUI state remain read-only. '
                  'The sole checklist-state exception is p1_todo/mark_done after independently verifying that specific todo outcome and its actual proof. '
                  'Preserve backend proof validation; do not create todos, repair implementation, run tests or modify other state. '
                  'This checklist exception applies to the read-only auditor instructions below.\n\n') + prompt
    return prompt

class NativeEpisode:
    def __init__(self, role):
        self.role = role

    async def run_episode(self, prompt, env, budget, live_trajectory_path=None):
        prompt = adapt_role_prompt(self.role, prompt)
        if live_trajectory_path:
            Path(str(live_trajectory_path)+'.effective-prompt.txt').write_text(prompt, encoding='utf8')
        command = spec['roles'][self.role]
        started = time.monotonic()
        # A fresh native context for each bounded episode. Verified history is
        # supplied by upstream's manager, never a stale native conversation.
        codex = spec.get('native_format') == 'codex'
        args = command['args'] + ([prompt] if codex else ['-q', prompt])
        child = await asyncio.create_subprocess_exec(
            command['command'], *args, cwd=command['cwd'],
            env={**os.environ, **command['env']},
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            start_new_session=os.name != 'nt', limit=64 * 1024 * 1024)
        children.add(child)
        chunks, errors = [], []
        failed = False
        # Upstream overwrites its raw trajectory with actions_log on closeout.
        # Retain the native JSON separately so tool/error receipts survive that normalization.
        native_path = str(live_trajectory_path)+'.native.jsonl' if live_trajectory_path else None
        trajectory = open(native_path, 'w', encoding='utf8') if native_path else None
        async def read_stdout():
            nonlocal failed
            async for raw in child.stdout:
                line = raw.decode('utf8', errors='replace')
                if trajectory:
                    trajectory.write(line)
                    trajectory.flush()
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                kind = event.get('type')
                if codex:
                    item = event.get('item') or {}
                    item_type = item.get('type')
                    if kind == 'item.completed' and item_type == 'agent_message':
                        # Progress prose may precede the final control headers.
                        chunks[:] = [item.get('text', '')]
                    elif kind == 'item.completed' and item_type == 'reasoning':
                        emit({'type': 'reasoning', 'text': item.get('text', '')})
                    elif item_type in ('mcp_tool_call', 'command_execution'):
                        if kind == 'item.started':
                            emit({'type': 'tool', 'id': item.get('id'),
                                  'name': item.get('tool', item_type),
                                  'input': item.get('arguments', item.get('command'))})
                        elif kind == 'item.completed':
                            emit({'type': 'tool_result', 'is_error':
                                  bool(item.get('error')) or item.get('status') == 'failed'})
                    elif kind == 'turn.failed':
                        failed = True
                        errors.append(str(event.get('error', event.get('message', event))))
                    elif kind == 'error':
                        # Codex emits these while reconnecting. Fatal completion is
                        # represented by turn.failed or a nonzero process exit.
                        errors.append(str(event.get('message', event)))
                    continue
                if kind == 'text':
                    chunks.append(event.get('text', ''))
                if kind == 'result':
                    if not chunks:
                        chunks.append(event.get('text', ''))
                    failed = failed or bool(event.get('error')) or bool(event.get('exit_code', 0))
                if kind == 'error':
                    failed = True
                    errors.append(str(event.get('message', event)))
                # Role prose is internal state; it must not masquerade as the
                # user's final reply or overwrite the session's native id.
                if kind in ('tool_use', 'tool_call', 'mcp_tool', 'tool', 'tool_result', 'model_route', 'reasoning'):
                    emit(event)
        async def read_stderr():
            tail = bytearray()
            while True:
                raw = await child.stderr.read(8192)
                if not raw:
                    break
                tail.extend(raw)
                del tail[:-65536]
            if child.returncode:
                errors.append(tail.decode('utf8', errors='replace'))
        status = 'done'
        try:
            await asyncio.wait_for(asyncio.gather(read_stdout(), read_stderr(), child.wait()), budget.max_duration_seconds)
            if child.returncode != 0 or failed:
                status = 'error'
        except asyncio.TimeoutError:
            status = 'timeout'
        finally:
            await stop_child(child)
            children.discard(child)
            if trajectory:
                trajectory.close()
        text = ''.join(chunks)
        # Upstream parses this normalized Claude result envelope to obtain role
        # control headers. Preserve the raw native trajectory separately.
        normalized = json.dumps({'type': 'result', 'result': text, 'is_error': status != 'done'})
        record = {'role': self.role, 'status': status, 'exit_code': child.returncode,
                  'duration_ms': round((time.monotonic()-started)*1000),
                  'native_trajectory_path': native_path}
        with open(root / 'episodes.jsonl', 'a', encoding='utf8') as log:
            log.write(json.dumps(record)+'\n')
        return EpisodeResult(status=status, actions_log=normalized,
            error='\n'.join(errors)[-65536:] or (None if status == 'done' else 'Native episode '+status),
            duration_ms=record['duration_ms'])

async def main():
    env = LocalEnvironment(tmp_dir=str(root / 'tmp'))
    config = HarnessConfig(max_total_episodes=spec['max_rounds'],
        workspace_path=spec['workspace'], harness_dir=str(root / 'harness'),
        log_dir=str(root / 'logs'), prompt_language='en')
    resume = (root / 'logs' / 'role_orchestration' / 'events.jsonl').exists()
    # Runtime failures remain durable. Retry the supervisor from its ledger,
    # bounded to three launches, rather than confusing a dead CLI with success.
    for attempt in range(3):
        report = await run(task=spec['task'], env=env, config=config,
            manager_agent=NativeEpisode('manager'),
            gui_executor_agent=NativeEpisode('executor'), cli_executor_agent=NativeEpisode('executor'),
            gui_auditor_agent=NativeEpisode('auditor'), cli_auditor_agent=NativeEpisode('auditor'),
            auditor_format_repair_agent=NativeEpisode('auditor'),
            final_response_agent=NativeEpisode('final_response'), resume=resume,
            progress=lambda event, payload: emit({'type': 'reasoning', 'text': 'LongHorizon '+event}))
        if report.get('completion_satisfied') or not str(report.get('abort_reason', '')).startswith('provider_'):
            break
        resume = True
    # Completion requires a clean aligned independent audit in upstream. Aglit's
    # existing respond_to_user tool additionally validates local todo closeout.
    if report.get('status') == 'cancelled':
        return
    if report.get('completion_satisfied'):
        result = await NativeEpisode('handoff').run_episode(
            'The independent LongHorizon audit accepted completion. Recheck Aglit todos and proofs, '
            'then deliver the verified answer using p1_system action="respond_to_user". '
            'Do not claim success if any required work or proof remains. Verified report:\n'+json.dumps(report),
            env, EpisodeBudget(max_duration_seconds=300))
        if result.status != 'done':
            emit({'type': 'error', 'message': 'Audited result could not be handed to the user'})
    elif report.get('abort_reason') == 'needs_human_input':
        await NativeEpisode('handoff').run_episode(
            'A concrete user answer is required. Keep unresolved todos open and use p1_system '
            'action="request_clarification" to ask the question from this verified report:\n'+json.dumps(report),
            env, EpisodeBudget(max_duration_seconds=300))
    elif report.get('status') != 'cancelled':
        emit({'type': 'error', 'message': 'LongHorizon task remains '+report.get('status', 'incomplete')+
              '; durable state is available for recovery: '+str(root)})

async def entry():
    task = asyncio.create_task(main())
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, task.cancel)
        except NotImplementedError:
            pass
    try:
        await task
    except asyncio.CancelledError:
        pass
    finally:
        for child in list(children):
            await stop_child(child)

asyncio.run(entry())
`;
