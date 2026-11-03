"""Bounded wire checks; the only executed tool reads an owned synthetic fixture."""
import json
import secrets
import time
import urllib.request


def run_protocol_probes(base_url, key, output, namespaces=False):
    model = 'mlx-community/Qwen3.5-9B-4bit'

    def run(request, filename):
        started = time.monotonic()
        events = []
        wire = urllib.request.Request(base_url + '/responses', data=json.dumps(request).encode(),
                                      headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(wire, timeout=120) as response:
                for line in response:
                    if time.monotonic() - started > 120:
                        raise TimeoutError('Responses probe exceeded 120 seconds')
                    if not line.startswith(b'data: '):
                        continue
                    raw = line[6:].strip()
                    if raw == b'[DONE]':
                        break
                    event = json.loads(raw)
                    events.append({'seconds': round(time.monotonic() - started, 3), 'event': event})
                    if event.get('type') in ('response.completed', 'response.failed', 'response.incomplete'):
                        break
        finally:
            (output / filename).write_text(json.dumps(events, indent=2))
        if not events or events[-1]['event'].get('type') != 'response.completed':
            raise RuntimeError('Responses probe did not complete')
        return events[-1]['event']['response']

    probe = {'model': model, 'stream': True, 'store': False, 'max_output_tokens': 256,
             'instructions': 'Reply concisely.',
             'input': [{'role': 'user', 'content': [{'type': 'input_text', 'text': 'Reply exactly AGLIT_HARNESS_OK'}]}]}
    response = run(probe, 'responses-probe.json')
    if response.get('output_text') != 'AGLIT_HARNESS_OK':
        raise RuntimeError('Responses text did not match')
    if not namespaces:
        return

    fixture = output / 'namespace-fixture.txt'
    fixture.write_text('LOCAL_TOOL_' + secrets.token_hex(12))
    tool = {'type': 'function', 'name': 'inspect', 'description': 'Read an owned fixture file.',
            'parameters': {'type': 'object', 'properties': {'path': {'type': 'string', 'enum': ['namespace-fixture.txt']}},
                           'required': ['path'], 'additionalProperties': False}, 'strict': True}
    probe.update(instructions='Use the provided tool before answering. Return only the file contents after receiving the tool result.',
                 tools=[{'type': 'namespace', 'name': 'benchmark', 'description': 'Owned read-only benchmark tools.', 'tools': [tool]}],
                 tool_choice={'type': 'function', 'namespace': 'benchmark', 'name': 'inspect'},
                 input=[{'role': 'user', 'content': [{'type': 'input_text', 'text': 'Call benchmark.inspect with path namespace-fixture.txt, then report its contents.'}]}])
    response = run(probe, 'namespace-call-probe.json')
    calls = [item for item in response.get('output', []) if item.get('type') == 'function_call']
    if len(calls) != 1 or calls[0].get('namespace') != 'benchmark' or calls[0].get('name') != 'inspect':
        raise RuntimeError('Canonical namespaced call was not preserved')
    call = calls[0]
    arguments = json.loads(call['arguments'])
    if arguments != {'path': 'namespace-fixture.txt'}:
        raise RuntimeError('Tool arguments failed exact fixture scope validation')
    result = fixture.read_text()
    probe['input'] += response['output'] + [{'type': 'function_call_output', 'call_id': call['call_id'], 'output': result}]
    probe['tool_choice'] = 'none'
    final = run(probe, 'namespace-result-probe.json')
    summary = {'namespace': call['namespace'], 'name': call['name'], 'arguments': arguments,
               'call_id': call['call_id'], 'actual_fixture_read': True,
               'result_matches': final.get('output_text') == result,
               'scope': 'Synthetic Responses round trip; not Aglit authority or tax-task completion'}
    (output / 'namespace-probe-result.json').write_text(json.dumps(summary, indent=2))
    if not summary['result_matches']:
        raise RuntimeError('Tool-result continuation did not reproduce the actual fixture')
