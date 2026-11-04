"""Actual Codex app-server dynamic-tool loop with a fixed read-only fixture."""
import json
import os
import select
import secrets
import signal
import subprocess
import time


def run_codex_tool_probe(cli, key, base_url, output, children, logs):
    home = output / 'codex-tool-home'
    home.mkdir(mode=0o700, exist_ok=True)
    fixture = home / 'fixture.txt'
    expected = 'CODEX_TOOL_' + secrets.token_hex(12)
    fixture.write_text(expected)
    command = [str(cli), 'app-server', '--stdio']
    settings = {
        'model_provider': 'model_connection',
        'model_providers.model_connection.name': 'Model connection',
        'model_providers.model_connection.base_url': base_url,
        'model_providers.model_connection.wire_api': 'responses',
        'model_providers.model_connection.env_key': 'AGLIT_MODEL_TEST_KEY',
        'model_providers.model_connection.requires_openai_auth': False,
        'features.shell_tool': False, 'features.unified_exec': False,
        'features.browser_use': False, 'features.browser_use_external': False,
        'features.in_app_browser': False, 'features.plugins': False,
        'features.remote_plugin': False, 'features.multi_agent': False,
        'features.goals': False, 'features.image_generation': False,
        'features.view_image': False, 'include_apply_patch_tool': False,
        'web_search': 'disabled',
    }
    for name, value in settings.items():
        command += ['-c', name + '=' + json.dumps(value)]
    log = (output / 'codex-tool-stderr.log').open('w')
    logs.append(log)
    child = subprocess.Popen(command, cwd=home, env=dict(os.environ, CODEX_HOME=str(home), AGLIT_MODEL_TEST_KEY=key),
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, start_new_session=True)
    children.append(child)
    events, calls, replies = [], [], []
    started, thread_id, terminal = time.monotonic(), None, None

    def send(value):
        child.stdin.write(json.dumps(value).encode() + b'\n')
        child.stdin.flush()

    send({'id': 1, 'method': 'initialize', 'params': {'clientInfo': {'name': 'local_mlx_protocol_probe', 'version': '1'},
                                                   'capabilities': {'experimentalApi': True}}})
    buffer = b''
    try:
        while time.monotonic() - started < 150:
            if child.poll() is not None:
                raise RuntimeError('Codex app-server exited before turn completion')
            if not select.select([child.stdout], [], [], 1)[0]:
                continue
            chunk = os.read(child.stdout.fileno(), 65536)
            if not chunk:
                raise RuntimeError('Codex app-server closed its output')
            buffer += chunk
            while b'\n' in buffer:
                line, buffer = buffer.split(b'\n', 1)
                event = json.loads(line)
                events.append({'seconds': round(time.monotonic() - started, 3), 'event': event})
                if 'error' in event and 'id' in event:
                    raise RuntimeError('Codex RPC rejected: ' + json.dumps(event['error']))
                if event.get('id') == 1 and 'result' in event:
                    send({'method': 'initialized'})
                    send({'id': 2, 'method': 'thread/start', 'params': {
                        'cwd': str(home), 'ephemeral': True, 'model': 'mlx-community/Qwen3.5-9B-4bit',
                        'modelProvider': 'model_connection', 'approvalPolicy': 'on-request', 'sandbox': 'read-only',
                        'baseInstructions': 'Use only the supplied benchmark tool to read the requested fixture. Honor its schema. After the tool result, return exactly its text. Do not invent file contents or execute other actions.',
                        'dynamicTools': [{'type': 'namespace', 'name': 'benchmark', 'description': 'Owned read-only fixture tools.',
                                          'tools': [{'type': 'function', 'name': 'inspect', 'description': 'Read fixture.txt and return its exact contents.',
                                                     'inputSchema': {'type': 'object', 'properties': {'path': {'type': 'string', 'enum': ['fixture.txt']}},
                                                                     'required': ['path'], 'additionalProperties': False}}]}]}})
                elif event.get('id') == 2 and 'result' in event:
                    thread_id = event['result']['thread']['id']
                    send({'id': 3, 'method': 'turn/start', 'params': {'threadId': thread_id,
                          'input': [{'type': 'text', 'text': 'Use benchmark.inspect to read fixture.txt, then return the exact contents.', 'text_elements': []}]}})
                elif event.get('method') == 'item/tool/call':
                    params = event['params']
                    if params.get('namespace') != 'benchmark' or params.get('tool') != 'inspect' or params.get('arguments') != {'path': 'fixture.txt'} or params.get('threadId') != thread_id:
                        raise RuntimeError('Unexpected tool call rejected before fixture read')
                    calls.append(params)
                    if len(calls) > 2:
                        raise RuntimeError('Repeated fixture tool loop')
                    send({'id': event['id'], 'result': {'success': True, 'contentItems': [{'type': 'inputText', 'text': fixture.read_text()}]}})
                elif 'id' in event and 'method' in event:
                    # Do not approve or execute any unexpected native capability.
                    send({'id': event['id'], 'error': {'code': -32601, 'message': 'Not available in this fixture probe'}})
                    raise RuntimeError('Unexpected server capability request was denied')
                elif event.get('method') == 'item/completed':
                    item = event.get('params', {}).get('item', {})
                    if item.get('type') == 'agentMessage':
                        replies.append(item.get('text', ''))
                elif event.get('method') == 'turn/completed':
                    terminal = event['params']['turn']
                    break
            if terminal is not None:
                break
        if terminal is None:
            raise TimeoutError('Codex dynamic-tool probe exceeded 150 seconds')
        result = {'thread_id': thread_id, 'turn_status': terminal.get('status'), 'tool_calls': calls,
                  'assistant_replies': replies, 'exact': bool(calls) and bool(replies) and replies[-1] == expected,
                  'seconds': round(time.monotonic() - started, 3),
                  'scope': 'Actual Codex app-server synthetic namespace loop; not the Aglit approval boundary or tax task'}
        (output / 'codex-tool-result.json').write_text(json.dumps(result, indent=2))
        if not result['exact'] or terminal.get('status') != 'completed':
            raise RuntimeError('Codex dynamic-tool result was not verified')
    finally:
        (output / 'codex-tool-events.json').write_text(json.dumps(events, indent=2))
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=5)
