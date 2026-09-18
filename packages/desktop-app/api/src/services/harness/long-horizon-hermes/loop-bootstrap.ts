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

class HermesEpisode:
    def __init__(self, role):
        self.role = role

    async def run_episode(self, prompt, env, budget, live_trajectory_path=None):
        command = spec['roles'][self.role]
        started = time.monotonic()
        # A fresh native context for each bounded episode. Verified history is
        # supplied by upstream's manager, never a stale native conversation.
        args = command['args'] + ['-q', prompt]
        child = await asyncio.create_subprocess_exec(
            command['command'], *args, cwd=command['cwd'],
            env={**os.environ, **command['env']},
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            start_new_session=os.name != 'nt', limit=64 * 1024 * 1024)
        children.add(child)
        chunks, errors = [], []
        failed = False
        trajectory = open(live_trajectory_path, 'w', encoding='utf8') if live_trajectory_path else None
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
        # control headers. Preserve the raw Hermes trajectory separately.
        normalized = json.dumps({'type': 'result', 'result': text, 'is_error': status != 'done'})
        record = {'role': self.role, 'status': status, 'exit_code': child.returncode,
                  'duration_ms': round((time.monotonic()-started)*1000)}
        with open(root / 'episodes.jsonl', 'a', encoding='utf8') as log:
            log.write(json.dumps(record)+'\n')
        return EpisodeResult(status=status, actions_log=normalized,
            error='\n'.join(errors)[-65536:] or (None if status == 'done' else 'Hermes episode '+status),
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
            manager_agent=HermesEpisode('manager'),
            gui_executor_agent=HermesEpisode('executor'), cli_executor_agent=HermesEpisode('executor'),
            gui_auditor_agent=HermesEpisode('auditor'), cli_auditor_agent=HermesEpisode('auditor'),
            auditor_format_repair_agent=HermesEpisode('auditor'),
            final_response_agent=HermesEpisode('final_response'), resume=resume,
            progress=lambda event, payload: emit({'type': 'reasoning', 'text': 'LongHorizon '+event}))
        if report.get('completion_satisfied') or not str(report.get('abort_reason', '')).startswith('provider_'):
            break
        resume = True
    # Completion requires a clean aligned independent audit in upstream. Aglit's
    # existing respond_to_user tool additionally validates local todo closeout.
    if report.get('status') == 'cancelled':
        return
    if report.get('completion_satisfied'):
        result = await HermesEpisode('handoff').run_episode(
            'The independent LongHorizon audit accepted completion. Recheck Aglit todos and proofs, '
            'then deliver the verified answer using p1_system action="respond_to_user". '
            'Do not claim success if any required work or proof remains. Verified report:\n'+json.dumps(report),
            env, EpisodeBudget(max_duration_seconds=300))
        if result.status != 'done':
            emit({'type': 'error', 'message': 'Audited result could not be handed to the user'})
    elif report.get('abort_reason') == 'needs_human_input':
        await HermesEpisode('handoff').run_episode(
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
