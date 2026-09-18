import * as fs from 'fs';
import * as path from 'path';

// Upstream stream-json installs text/tool callbacks but omits reasoning. Extend
// that emitter for this invocation only; do not patch the installed Hermes tree.
export const HERMES_STREAM_JSON_BOOTSTRAP = `
import sys
import os
import time
import json
_aglit_boot_started = time.monotonic()
_aglit_trace_enabled = os.environ.get("AGLIT_HERMES_STARTUP_TRACE") == "1"
def _aglit_trace(stage, **fields):
    if _aglit_trace_enabled:
        print(json.dumps({"aglit_hermes_timing": stage, "elapsed_ms": round((time.monotonic() - _aglit_boot_started) * 1000), **fields}), file=sys.stderr, flush=True)
# The signed loopback gateway serves remote inference, not a local model server.
# Pricing discovery otherwise probes LM Studio/Ollama/llama.cpp/vLLM synchronously.
if os.environ.get("AGLIT_HERMES_SIGNED_GATEWAY") == "1":
    import agent.model_metadata as _aglit_metadata
    _aglit_original_detect = _aglit_metadata.detect_local_server_type
    _aglit_gateway_url = os.environ.get("OPENAI_BASE_URL", "").rstrip("/")
    def _aglit_detect_server(base_url, api_key=""):
        if _aglit_gateway_url and str(base_url).rstrip("/") == _aglit_gateway_url:
            return None
        return _aglit_original_detect(base_url, api_key=api_key)
    _aglit_metadata.detect_local_server_type = _aglit_detect_server
from hermes_cli.stream_json import StreamJsonEmitter
_original_attach = StreamJsonEmitter.attach
_original_emit = StreamJsonEmitter._emit

def _emit_with_route(self, event):
    agent = getattr(self, "_aglit_agent", None)
    if agent is not None:
        route = (str(getattr(agent, "model", "")), str(getattr(agent, "provider", "")))
        if route != getattr(self, "_aglit_last_route", None):
            self._aglit_last_route = route
            _original_emit(self, {"type": "model_route", "model": route[0], "provider": route[1]})
    _original_emit(self, event)

StreamJsonEmitter._emit = _emit_with_route

def _attach_with_reasoning(self, agent):
    self._aglit_agent = agent
    _aglit_trace("agent_attached")
    if _aglit_trace_enabled:
        from openai.resources.responses.responses import Responses
        from openai.resources.chat.completions.completions import Completions
        for resource in (Responses, Completions):
            original = resource.create
            if getattr(original, "_aglit_timing", False):
                continue
            def timed_create(self, *args, _original=original, **kwargs):
                _aglit_trace("model_request_start", model=kwargs.get("model"))
                started = time.monotonic()
                try:
                    return _original(self, *args, **kwargs)
                finally:
                    _aglit_trace("model_request_headers", duration_ms=round((time.monotonic() - started) * 1000))
            timed_create._aglit_timing = True
            resource.create = timed_create
    result = _original_attach(self, agent)
    def on_reasoning(text):
        if text:
            self._emit({"type": "reasoning", "text": str(text)})
    agent.reasoning_callback = on_reasoning
    return result

StreamJsonEmitter.attach = _attach_with_reasoning
from hermes_cli.main import main
_aglit_trace("cli_import_complete")
sys.argv = ["hermes"] + sys.argv[1:]
main()
`;

export const buildHermesStreamJsonCommand = (cliPath: string, args: string[]) => {
  const interpreter = path.join(
    path.dirname(cliPath),
    process.platform === 'win32' ? 'python.exe' : 'python'
  );
  if (!fs.existsSync(interpreter)) {
    throw new Error(`Hermes reasoning streaming requires its Python interpreter beside ${cliPath}`);
  }
  return { command: interpreter, args: ['-c', HERMES_STREAM_JSON_BOOTSTRAP, ...args] };
};
