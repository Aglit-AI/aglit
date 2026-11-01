/** Embedded in the native bundle. Credentials enter through the private stdin
 * pipe, never argv, environment, a token file, a listening port or logging. Each
 * invocation has its own interpreter, so provider globals cannot cross accounts. */
export const LITELLM_VERSION = '1.106.6';
export const litellmWorkerSource = String.raw`
import asyncio, contextlib, importlib.metadata, json, logging, os, sys
wire = sys.stdout
sys.stdout = open(os.devnull, 'w')
sys.stderr = open(os.devnull, 'w')
logging.disable(logging.CRITICAL)
os.environ['LITELLM_LOCAL_MODEL_COST_MAP'] = 'True'
os.environ['DO_NOT_TRACK'] = '1'
os.environ['PYTHON_DOTENV_DISABLED'] = '1'
started = False
def begin(status, streaming=False, retry_after=None):
    global started
    headers = {'content-type': 'text/event-stream' if streaming else 'application/json'}
    if retry_after is not None:
        headers['retry-after'] = retry_after
    wire.write(json.dumps({'status': status, 'headers': headers}) + '\n')
    wire.flush()
    started = True
def data(value):
    wire.write('data: ' + json.dumps(value, separators=(',', ':')) + '\n\n')
    wire.flush()
async def run():
    if importlib.metadata.version('litellm') != '1.106.6' or importlib.metadata.version('mcp') != '2.3.0':
        raise RuntimeError()
    import litellm
    litellm.suppress_debug_info = True
    litellm.telemetry = False
    envelope = json.loads(sys.stdin.buffer.read(5 * 1048576))
    binding, request = envelope['binding'], envelope['request']
    provider = binding['provider']
    kwargs = {'model': binding['model'], 'api_key': binding['apiKey'],
              'api_base': binding['baseUrl'], 'num_retries': 0, 'timeout': 280}
    if provider == 'codex':
        # The freshly admitted Codex catalog determines available models. New
        # model names must not make the SDK buffer a native Responses stream.
        litellm.register_model({binding['model']: {'litellm_provider': 'openai',
            'mode': 'responses', 'supports_native_streaming': True}})
        # Use the native Responses transport with explicitly supplied account
        # credentials. The chatgpt/ provider in this pinned release reads a
        # process-global auth file and is deliberately not used for pools.
        kwargs['model'] = 'openai/' + binding['model']
        kwargs['extra_headers'] = {'ChatGPT-Account-Id': binding['upstreamAccountId'],
                                   'originator': 'codex_cli_rs'}
        request['store'] = False
        if isinstance(request.get('input'), str):
            request['input'] = [{'role': 'user', 'content': request['input']}]
        request.setdefault('instructions', '')
    else:
        kwargs['model'] = provider + '/' + binding['model']
    streaming = request.get('stream', False)
    if provider == 'codex':
        request['stream'] = True
    request.pop('model', None)
    result = await litellm.aresponses(**request, **kwargs)
    if request.get('stream'):
        final = None
        async for event in result:
            value = event.model_dump(mode='json', exclude_none=True) if hasattr(event, 'model_dump') else dict(event)
            if streaming:
                if not started: begin(200, True)
                data(value)
            if value.get('type') == 'response.completed':
                final = value.get('response')
        if final is None:
            raise RuntimeError()
        if streaming:
            if not started: raise RuntimeError()
            wire.write('data: [DONE]\n\n')
        else:
            begin(200)
            wire.write(json.dumps(final, separators=(',', ':')))
    else:
        begin(200)
        wire.write(result.model_dump_json(exclude_none=True))
    wire.flush()
try:
    asyncio.run(run())
except BaseException as error:
    if started:
        # A nonzero exit becomes a stream error in the native transport. Never
        # manufacture a completed response or retry after publishing events.
        pass
    else:
        status = getattr(error, 'status_code', 502)
        if not isinstance(status, int) or status < 400 or status > 599: status = 502
        headers = getattr(getattr(error, 'response', None), 'headers', {}) or {}
        retry = headers.get('retry-after')
        if not isinstance(retry, str) or len(retry) > 128 or '\n' in retry or '\r' in retry: retry = None
        begin(status, retry_after=retry)
        wire.write('{"error":{"code":"provider_unavailable","message":"Provider request unavailable"}}')
        wire.flush()
    sys.exit(1)
`;
