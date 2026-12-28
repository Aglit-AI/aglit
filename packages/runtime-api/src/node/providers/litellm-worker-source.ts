/** Embedded in the native bundle. Credentials enter through the private stdin
 * pipe, never argv, environment, a token file, a listening port or logging.
 *
 * Modes:
 * - default: one request per interpreter (stdin envelope, raw head line + body on stdout).
 * - serve: one long-lived interpreter imports LiteLLM once and serves many
 *   concurrent requests. Each stdin line is {"id":n,"envelope":{...}} or
 *   {"id":n,"cancel":true}; each stdout line is {"id":n,"body":"..."} or
 *   {"id":n,"end":0|1}. The concatenated bodies equal the single-request stream.
 *   Credentials stay per request; only process-global SDK switches are refused
 *   here (the caller keeps those requests on a dedicated interpreter). */
export const LITELLM_VERSION = '1.106.12';
export const litellmWorkerSource = String.raw`
import asyncio, contextlib, importlib.metadata, json, logging, os, sys
wire = sys.stdout
sys.stdout = open(os.devnull, 'w')
sys.stderr = open(os.devnull, 'w')
logging.disable(logging.CRITICAL)
os.environ['LITELLM_LOCAL_MODEL_COST_MAP'] = 'True'
os.environ['DO_NOT_TRACK'] = '1'
os.environ['PYTHON_DOTENV_DISABLED'] = '1'
SERVE = len(sys.argv) > 1 and sys.argv[1] == 'serve'
class Reply:
    def __init__(self, rid=None):
        self.rid = rid
        self.started = False
    def write(self, text):
        if self.rid is None: wire.write(text)
        else: wire.write(json.dumps({'id': self.rid, 'body': text}, separators=(',', ':')) + '\n')
    def flush(self):
        wire.flush()
    def begin(self, status, streaming=False, retry_after=None):
        headers = {'content-type': 'text/event-stream' if streaming else 'application/json'}
        if retry_after is not None:
            headers['retry-after'] = retry_after
        self.write(json.dumps({'status': status, 'headers': headers, 'modelMatch': getattr(self, 'model_match', None)}) + '\n')
        self.flush()
        self.started = True
    def data(self, value):
        self.write('data: ' + json.dumps(value, separators=(',', ':')) + '\n\n')
        self.flush()
    def end(self, code):
        if getattr(self, 'ended', False): return
        self.ended = True
        if self.rid is not None:
            wire.write(json.dumps({'id': self.rid, 'end': code}) + '\n')
            wire.flush()
litellm = None
def load():
    global litellm
    if litellm is not None: return
    if importlib.metadata.version('litellm') != '1.106.12' or importlib.metadata.version('mcp') != '2.3.0':
        raise RuntimeError()
    import litellm as sdk
    sdk.suppress_debug_info = True
    sdk.telemetry = False
    litellm = sdk
class ModelMismatch(Exception):
    status_code = 409

def verify_model(binding, reply, value):
    if binding['provider'] != 'xai' or not isinstance(value, dict): return
    response = value.get('response') or value
    if not isinstance(response, dict) or not response.get('model'): return
    actual = response['model']
    expected = binding['model']
    if actual not in (expected, 'xai/' + expected):
        reply.model_match = False
        raise ModelMismatch()
    reply.model_match = True

async def handle(envelope, reply):
    load()
    binding, request = envelope['binding'], envelope['request']
    protocol = envelope.get('protocol', 'responses')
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
        # Codex uses its thread id as both prompt_cache_key and the session_id
        # routing header. Without the header the backend spreads one thread's
        # requests across cache replicas and only the shared prefix hits.
        cache_key = request.get('prompt_cache_key')
        if isinstance(cache_key, str) and 0 < len(cache_key) <= 256 and cache_key.isprintable():
            kwargs['extra_headers']['session_id'] = cache_key
        request['store'] = False
        if isinstance(request.get('input'), str):
            request['input'] = [{'role': 'user', 'content': request['input']}]
        if protocol == 'responses': request.setdefault('instructions', '')
    else:
        kwargs['model'] = provider + '/' + binding['model']
        if binding.get('credentialKind') == 'grok-cli-oauth':
            kwargs['extra_headers'] = {'X-XAI-Token-Auth': 'xai-grok-cli',
                'x-grok-client-identifier': 'grok-shell', 'x-grok-client-version': '1.0.70',
                'User-Agent': 'grok-cli/1.0.70'}
        elif binding.get('credentialKind') == 'github-copilot':
            if binding['model'].startswith('chat_completions/'):
                # Codex can inherit a reasoning preference from the agent even
                # for a model without that capability. Translate only this
                # optional control using the pinned SDK's target-model contract;
                # keep tools and all other unsupported parameters strict.
                target = binding['model'][len('chat_completions/'):]
                supported = litellm.get_supported_openai_params(model=target, custom_llm_provider='openai')
                if supported is not None and 'reasoning_effort' not in supported:
                    request.pop('reasoning', None)
                    request.pop('reasoning_effort', None)
            if not binding['model'].startswith('chat_completions/'):
                # The native account catalog admitted this model's Responses
                # endpoint. SDK name heuristics cannot override that contract.
                litellm.register_model({binding['model']: {'litellm_provider': 'openai',
                    'mode': 'responses', 'supports_native_streaming': True}})
            kwargs['extra_headers'] = {'Editor-Version': 'vscode/1.95.0',
                'Editor-Plugin-Version': 'copilot-chat/0.26.7', 'User-Agent': 'GitHubCopilotChat/0.26.7',
                'Copilot-Integration-Id': 'vscode-chat', 'X-GitHub-Api-Version': '2025-04-01', 'X-Initiator': 'user'}
    if provider == 'xai' and protocol == 'responses':
        # xAI's native Responses endpoint rejects Codex namespace tools. Use
        # the SDK's reversible Responses/Chat adapter, preserving tool ownership.
        kwargs['use_chat_completions_api'] = True
    if provider not in ('openai', 'codex'):
        request.pop('prompt_cache_key', None)
        request.pop('prompt_cache_retention', None)
    streaming = request.get('stream', False)
    if protocol == 'chat-completions':
        if provider == 'openai' and binding['model'].startswith('chat_completions/'):
            kwargs['model'] = 'openai/' + binding['model'][len('chat_completions/'):]
        if provider == 'codex':
            # Process-global SDK switch: only ever set on a dedicated interpreter.
            if SERVE: raise RuntimeError()
            litellm.route_all_chat_openai_to_responses = True
            request['stream'] = True
            leading = []
            for message in request.get('messages', []):
                if message.get('role') != 'system': break
                if isinstance(message.get('content'), str): leading.append(message['content'])
            if not any(leading): kwargs['extra_body'] = {'instructions': ''}
        request.pop('model', None)
        result = await litellm.acompletion(**request, **kwargs)
        if request.get('stream'):
            completed = False
            chunks = []
            async for event in result:
                value = event.model_dump(mode='json', exclude_none=True)
                verify_model(binding, reply, value)
                if streaming:
                    if not reply.started: reply.begin(200, True)
                    reply.data(value)
                else: chunks.append(event)
                if any(choice.get('finish_reason') for choice in value.get('choices', [])): completed = True
            if not completed: raise RuntimeError()
            if streaming: reply.write('data: [DONE]\n\n')
            else:
                reply.begin(200)
                reply.write(litellm.stream_chunk_builder(chunks, messages=request.get('messages')).model_dump_json(exclude_none=True))
        else:
            if provider == 'xai': verify_model(binding, reply, result.model_dump(mode='json', exclude_none=True))
            reply.begin(200)
            reply.write(result.model_dump_json(exclude_none=True))
        reply.flush()
        return
    if provider == 'codex':
        request['stream'] = True
    request.pop('model', None)
    result = await litellm.aresponses(**request, **kwargs)
    if request.get('stream'):
        final = None
        items = []
        async for event in result:
            value = event.model_dump(mode='json', exclude_none=True) if hasattr(event, 'model_dump') else dict(event)
            verify_model(binding, reply, value)
            if streaming:
                if not reply.started: reply.begin(200, True)
                reply.data(value)
            if value.get('type') == 'response.output_item.done' and isinstance(value.get('item'), dict):
                items.append(value['item'])
            if value.get('type') == 'response.completed':
                final = value.get('response')
        if final is None:
            raise RuntimeError()
        # Codex can send finished items only as output_item.done events and
        # complete with an empty output. Keep them for non-streaming callers.
        if not streaming and isinstance(final, dict) and not final.get('output') and items:
            final['output'] = items
        if streaming:
            if not reply.started: raise RuntimeError()
            reply.write('data: [DONE]\n\n')
        else:
            reply.begin(200)
            reply.write(json.dumps(final, separators=(',', ':')))
    else:
        if provider == 'xai': verify_model(binding, reply, result.model_dump(mode='json', exclude_none=True))
        reply.begin(200)
        reply.write(result.model_dump_json(exclude_none=True))
    reply.flush()
def fail(reply, error):
    if reply.started:
        # A nonzero exit becomes a stream error in the native transport. Never
        # manufacture a completed response or retry after publishing events.
        pass
    else:
        status = getattr(error, 'status_code', 502)
        if not isinstance(status, int) or status < 400 or status > 599: status = 502
        headers = getattr(getattr(error, 'response', None), 'headers', {}) or {}
        retry = headers.get('retry-after')
        if not isinstance(retry, str) or len(retry) > 128 or '\n' in retry or '\r' in retry: retry = None
        reply.begin(status, retry_after=retry)
        # Fixed classifications only: provider messages may echo credentials or
        # request content and must never enter diagnostics or model responses.
        kinds = {'UnsupportedParamsError', 'BadRequestError', 'AuthenticationError',
                 'PermissionDeniedError', 'NotFoundError', 'RateLimitError',
                 'APIConnectionError', 'Timeout', 'InternalServerError'}
        kind = type(error).__name__
        details = {'code': 'provider_unavailable', 'message': 'Provider request unavailable'}
        if kind == 'ModelMismatch':
            details = {'code': 'model_mismatch', 'message': 'Grok returned a different model than requested. Output rejected.'}
        if kind in kinds: details['type'] = kind
        if kind == 'UnsupportedParamsError':
            message = str(error).lower()
            details['unsupported_parameters'] = [name for name in
                ('reasoning', 'temperature', 'parallel_tool_calls', 'service_tier',
                 'store', 'stream_options', 'max_tokens', 'max_completion_tokens',
                 'max_output_tokens', 'tools', 'tool_choice', 'include', 'prompt_cache_key',
                 'prompt_cache_retention', 'context_management', 'safety_identifier',
                 'background', 'text', 'truncation', 'metadata') if name in message]
        if kind == 'BadRequestError':
            message = str(error).lower()
            constraints = {'developer_role': ('developer', 'role'),
                'tool_schema': ('schema',), 'tool_name': ('tool', 'name'),
                'context_length': ('context', 'length'), 'max_tokens': ('max_tokens',),
                'model_not_supported': ('model_not_supported',),
                'too_many_tools': ('too many', 'tools')}
            details['request_constraints'] = [name for name, words in constraints.items()
                if all(word in message for word in words)]
            if 'schema' in message:
                details['schema_keywords'] = [name for name in
                    ('allOf', 'anyOf', 'oneOf', 'strict', 'required', 'additionalProperties',
                     '$ref', 'properties', 'prefixItems', 'items', 'type') if name.lower() in message]
        reply.write(json.dumps({'error': details}))
        reply.flush()
async def single():
    envelope = json.load(sys.stdin.buffer)
    await handle(envelope, single_reply)
async def serve():
    load()
    wire.write('{"ready":true}\n')
    wire.flush()
    if sys.platform == 'win32':
        # The stdin pipe inherited from Node cannot be read by the Windows proactor.
        # Keep the blocking read off the loop so requests and cancellations still multiplex.
        async def read_line():
            return await asyncio.to_thread(sys.stdin.buffer.readline)
    else:
        loop = asyncio.get_running_loop()
        reader = asyncio.StreamReader(limit=sys.maxsize)
        await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
        read_line = reader.readline
    tasks = {}
    async def one(envelope, reply):
        try:
            await handle(envelope, reply)
        except asyncio.CancelledError:
            raise
        except BaseException as error:
            with contextlib.suppress(BaseException): fail(reply, error)
            raise
    def finished(rid, reply, task):
        # Runs even when a task is cancelled before its coroutine starts.
        tasks.pop(rid, None)
        reply.end(0 if not task.cancelled() and task.exception() is None else 1)
    while True:
        line = await read_line()
        if not line: break
        message = json.loads(line)
        rid = message.get('id')
        if not isinstance(rid, int) or isinstance(rid, bool): continue
        if message.get('cancel') is True:
            task = tasks.get(rid)
            if task: task.cancel()
            continue
        if rid in tasks: continue
        reply = Reply(rid)
        task = asyncio.ensure_future(one(message['envelope'], reply))
        tasks[rid] = task
        task.add_done_callback(lambda done, rid=rid, reply=reply: finished(rid, reply, done))
    for task in list(tasks.values()): task.cancel()
    if tasks: await asyncio.gather(*tasks.values(), return_exceptions=True)
if SERVE:
    asyncio.run(serve())
else:
    single_reply = Reply()
    try:
        asyncio.run(single())
    except BaseException as error:
        fail(single_reply, error)
        sys.exit(1)
`;
