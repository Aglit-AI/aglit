/** Embedded in the native bundle. Credentials enter through the private stdin
 * pipe, never argv, environment, a token file, a listening port or logging. Each
 * invocation has its own interpreter, so provider globals cannot cross accounts. */
import { MODEL_WORKER_ENVELOPE_MAX_BYTES } from './model-request-limits';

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
    envelope = json.loads(sys.stdin.buffer.read(${MODEL_WORKER_ENVELOPE_MAX_BYTES + 1}))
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
        # Codex cache affinity is an optional optimization unsupported by xAI Chat.
        request.pop('prompt_cache_key', None)
    streaming = request.get('stream', False)
    if protocol == 'chat-completions':
        if provider == 'openai' and binding['model'].startswith('chat_completions/'):
            kwargs['model'] = 'openai/' + binding['model'][len('chat_completions/'):]
        if provider == 'codex':
            # Per-invocation interpreter: this SDK flag cannot affect another account.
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
                if streaming:
                    if not started: begin(200, True)
                    data(value)
                else: chunks.append(event)
                if any(choice.get('finish_reason') for choice in value.get('choices', [])): completed = True
            if not completed: raise RuntimeError()
            if streaming: wire.write('data: [DONE]\n\n')
            else:
                begin(200)
                wire.write(litellm.stream_chunk_builder(chunks, messages=request.get('messages')).model_dump_json(exclude_none=True))
        else:
            begin(200)
            wire.write(result.model_dump_json(exclude_none=True))
        wire.flush()
        return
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
        # Fixed classifications only: provider messages may echo credentials or
        # request content and must never enter diagnostics or model responses.
        kinds = {'UnsupportedParamsError', 'BadRequestError', 'AuthenticationError',
                 'PermissionDeniedError', 'NotFoundError', 'RateLimitError',
                 'APIConnectionError', 'Timeout', 'InternalServerError'}
        kind = type(error).__name__
        details = {'code': 'provider_unavailable', 'message': 'Provider request unavailable'}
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
        wire.write(json.dumps({'error': details}))
        wire.flush()
    sys.exit(1)
`;
