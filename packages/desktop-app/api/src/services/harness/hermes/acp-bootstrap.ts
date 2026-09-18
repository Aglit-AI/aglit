export const HERMES_ACP_BOOTSTRAP = `
import os, sys, json, asyncio
from pathlib import Path
from acp_adapter.entry import _load_env, _setup_logging
_setup_logging()
_load_env()
from hermes_cli.config import load_config
from hermes_cli.mcp_startup import start_background_mcp_discovery
import logging
start_background_mcp_discovery(logger=logging.getLogger('aglit-acp'), thread_name='aglit-acp-mcp')
import run_agent
from acp_adapter.server import HermesACPAgent
from acp_adapter.session import SessionManager
from hermes_cli.runtime_provider import resolve_runtime_provider
import acp
_config = load_config()
def _notify(method, params):
    print(json.dumps({'jsonrpc': '2.0', 'method': method, 'params': params}), flush=True)

class AglitAIAgent(run_agent.AIAgent):
    def __init__(self, **kwargs):
        kwargs['enabled_toolsets'] = ['mcp-' + name for name, cfg in _config.get('mcp_servers', {}).items()
                                     if not isinstance(cfg, dict) or cfg.get('enabled', True) is not False]
        kwargs['disabled_toolsets'] = _config.get('agent', {}).get('disabled_toolsets', [])
        kwargs['model'] = os.environ.get('AGLIT_MODEL') or kwargs.get('model')
        kwargs['reasoning_config'] = {'enabled': True, 'effort': os.environ.get('AGLIT_REASONING_EFFORT', 'low')}
        kwargs['ephemeral_system_prompt'] = os.environ.get('HERMES_EPHEMERAL_SYSTEM_PROMPT', '')
        kwargs['skip_memory'] = True
        kwargs['skip_background_review'] = True
        kwargs['skip_context_files'] = True
        super().__init__(**kwargs)
        unexpected = [name for name in self.valid_tool_names
                      if not name.startswith('mcp_') and name not in ('tool_search', 'tool_describe', 'tool_call')]
        if unexpected:
            raise RuntimeError('Unexpected native tools in employee ACP runtime: ' + ', '.join(unexpected))

class AglitSessionManager(SessionManager):
    def _make_agent(self, **kwargs):
        model_cfg = _config.get('model', {})
        model = kwargs.get('model') or model_cfg.get('default')
        runtime = resolve_runtime_provider(requested=model_cfg.get('provider'), target_model=model)
        from hermes_cli.mcp_startup import ensure_mcp_discovery_before_agent_build
        ensure_mcp_discovery_before_agent_build(logger=logging.getLogger('aglit-acp'),
                                               thread_name='aglit-acp-mcp')
        agent = AglitAIAgent(platform='acp', quiet_mode=True, session_id=kwargs['session_id'],
                            session_db=self._get_db(), cwd=kwargs['cwd'], model=model,
                            provider=runtime.get('provider'), api_mode=runtime.get('api_mode'),
                            base_url=model_cfg.get('base_url') or runtime.get('base_url'),
                            api_key=runtime.get('api_key'), command=runtime.get('command'),
                            args=list(runtime.get('args') or []))
        agent._print_fn = lambda *args, **kwargs: print(*args, **dict(kwargs, file=sys.stderr))
        return agent

    def _restore(self, session_id):
        db = self._get_db()
        row = db.get_session(session_id) if db is not None else None
        if row is None:
            return None
        # Adopt existing CLI history without relabelling or fabricating its durable source.
        if row.get('source') == 'acp':
            return super()._restore(session_id)
        history = db.get_messages_as_conversation(session_id, repair_alternation=True)
        cwd = os.environ['AGLIT_SESSION_PATH']
        agent = self._make_agent(session_id=session_id, cwd=cwd)
        agent._session_db_created = True
        return self._install_state(session_id, agent, cwd, agent.model, history, persist=False)

class AglitACPAgent(HermesACPAgent):
    def _wire_turn_callbacks(self, state, session_id, conn, loop):
        callbacks = super()._wire_turn_callbacks(state, session_id, conn, loop)
        progress = state.agent.tool_progress_callback
        step = state.agent.step_callback
        def _step(*args, **kwargs):
            _notify('aglit/model_route', {'model': str(state.agent.model),
                                        'provider': str(state.agent.provider)})
            if step is not None:
                step(*args, **kwargs)
        state.agent.step_callback = _step
        def _progress(event_type, *args, **kwargs):
            if progress is not None:
                progress(event_type, *args, **kwargs)
            # Hermes emits this only after appending and flushing the canonical tool result.
            # ACP's normal completion update waits until the next iteration's step callback.
            if event_type == 'tool.completed':
                _notify('aglit/tool_result', {'isError': bool(kwargs.get('is_error', False))})
        state.agent.tool_progress_callback = _progress
        return callbacks

    def _run_agent_turn(self, **kwargs):
        state = kwargs['state']
        turn_path = Path(os.environ['HERMES_HOME']) / 'aglit-current-turn.json'
        turn = json.loads(turn_path.read_text())
        state.agent.ephemeral_system_prompt = turn['instructions']
        state.agent.reasoning_config = {'enabled': True, 'effort': turn['reasoningEffort']}
        result = super()._run_agent_turn(**kwargs)
        if result.get('failed') or str(result.get('final_response', '')).startswith('Error:'):
            _notify('aglit/error', {'message': str(result.get('error') or result.get('final_response'))})
        # Compression may rotate Hermes' native ID while ACP keeps its stable handle.
        _notify('aglit/native_session', {'sessionId': str(state.agent.session_id)})
        return result

asyncio.run(acp.run_agent(AglitACPAgent(session_manager=AglitSessionManager()), use_unstable_protocol=True))
`;
