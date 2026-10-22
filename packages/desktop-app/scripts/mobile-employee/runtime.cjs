'use strict';

// Runs inside the networkless container. All outside capabilities cross stdio.
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { computerSchema: schema, readFrames } = require('./contract.cjs');
const { createComputer } = require('./computer.cjs');
const modelOperation = require('./model-operation.generated.json');

const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const waiting = new Map(), models = new Map();
let child, server, initialized = false, active = false, stopping = false, threadId, sequence = 0;
const requests = new Map();
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const item of waiting.values()) { clearTimeout(item.timer); item.reject(Error('Employee stopped')); }
  waiting.clear();
  for (const response of models.values()) response.destroy();
  models.clear();
  server?.close(); child?.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300);
}
function relay(kind, payload) {
  if (waiting.size >= 8) return Promise.reject(Error('Too many pending phone operations'));
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(Error('Phone outcome unknown; view before issuing another action')); }, 90000);
    waiting.set(id, { resolve, reject, timer });
    send({ kind, id, payload });
  });
}
function rpc(method, params) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { requests.delete(id); reject(Error('Employee runtime request timed out')); }, 30000);
    requests.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
}
const computer = createComputer(args => relay('phone_control', args));
async function start(config) {
  initialized = true;
  fs.mkdirSync('/state/codex', { recursive: true, mode: 0o700 });
  const bindingPath = '/state/binding.json';
  const identity = { employee_id: config.employee_id, binding_hash: config.binding_hash };
  if (fs.existsSync(bindingPath)) {
    if (JSON.stringify(JSON.parse(fs.readFileSync(bindingPath, 'utf8'))) !== JSON.stringify(identity)) {
      throw Error('This employee storage belongs to a different phone or identity');
    }
  } else fs.writeFileSync(bindingPath, JSON.stringify(identity), { mode: 0o600, flag: 'wx' });
  if (config.control_only) { send({ kind: 'ready', ...identity }); return; }
  const secret = randomUUID();
  server = http.createServer(async (req, res) => {
    if (req.method !== modelOperation.method || req.url !== modelOperation.path || req.headers.authorization !== `Bearer ${secret}`) {
      res.writeHead(403).end(); return;
    }
    if (models.size >= 2) { res.writeHead(429).end(); return; }
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > modelOperation.max_request_bytes) throw Error('Model request too large');
        chunks.push(chunk);
      }
      const id = randomUUID();
      models.set(id, res);
      res.on('close', () => { if (models.delete(id)) send({ kind: 'model_cancel', id }); });
      send({ kind: 'model', id, payload: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
    } catch { if (!res.headersSent) res.writeHead(400); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const cliConfig = [
    'model_provider = "mobile_relay"', 'approval_policy = "never"', 'sandbox_mode = "read-only"',
    'web_search = "disabled"', 'cli_auth_credentials_store = "ephemeral"',
    '[features]', 'shell_tool = false', 'unified_exec = false', 'apply_patch_freeform = false',
    'shell_snapshot = false', 'multi_agent = false', 'apps = false',
    '[model_providers.mobile_relay]', 'name = "Mobile employee relay"',
    `base_url = ${JSON.stringify(baseUrl)}`, 'wire_api = "responses"',
    'env_key = "AGLIT_MOBILE_MODEL_TOKEN"', 'requires_openai_auth = false',
    'request_max_retries = 0', 'stream_max_retries = 0',
  ].join('\n');
  fs.writeFileSync('/state/codex/config.toml', cliConfig, { mode: 0o600 });
  child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
    cwd: '/state', stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: '/state', CODEX_HOME: '/state/codex',
      AGLIT_MOBILE_MODEL_TOKEN: secret, LANG: 'C.UTF-8' },
  });
  // Native stderr may contain credentials or request payloads. Surface structured events only.
  child.stderr.resume();
  child.on('error', () => { send({ kind: 'fatal', error: 'Codex could not start' }); stop(1); });
  child.on('exit', () => { if (!stopping) stop(1); });
  readFrames(child.stdout, message => {
    if (message.id !== undefined && !message.method) {
      const pending = requests.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer); requests.delete(message.id);
      if (message.error) pending.reject(Error('Codex rejected ' + message.error.code));
      else pending.resolve(message.result);
    } else if (message.method && message.id !== undefined) {
      if (message.method !== 'item/tool/call' || message.params?.tool !== 'p1_codex_computer') {
        child.stdin.write(JSON.stringify({ id: message.id, error: { code: -32601, message: 'Only p1_codex_computer phone controls are available' } }) + '\n');
        return;
      }
      computer(message.params.arguments).then(result => {
        const { image, ...metadata } = result;
        child.stdin.write(JSON.stringify({ id: message.id, result: { success: true, contentItems: [
          { type: 'inputText', text: JSON.stringify(metadata) },
          ...(image ? [{ type: 'inputImage', imageUrl: `data:${image.mimeType};base64,${image.data}` }] : []),
        ] } }) + '\n');
      }, error => child.stdin.write(JSON.stringify({ id: message.id, result: {
        success: false, contentItems: [{ type: 'inputText', text: error.message }],
      } }) + '\n'));
    } else if (message.method === 'item/completed' && message.params?.item?.type === 'agentMessage') {
      send({ kind: 'message', text: message.params.item.text });
    } else if (message.method === 'turn/completed') {
      active = false;
      send({ kind: 'turn_completed', status: message.params.turn.status, error: message.params.turn.error ? 'Model turn failed' : undefined });
    }
  }, () => stop(1));
  await rpc('initialize', { clientInfo: { name: 'aglit_mobile_employee', version: '0.1.0' }, capabilities: { experimentalApi: true } });
  child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
  const options = {
    cwd: '/state', approvalPolicy: 'never', sandbox: 'read-only',
    ...(config.model ? { model: config.model } : {}),
    developerInstructions: `You are ${config.employee_id}, assigned exclusively to one physical ${config.platform} phone. Use p1_codex_computer for all interaction. Initialize cua.getApp with iPhone in execute, read its returned API documentation, and use capture for proof. JavaScript runs only in the isolated container. Do not retry uncertain mutations; view first. You have no host files, host shell, browser, app installation, or device-switching capability.`,
    dynamicTools: [{ type: 'function', name: 'p1_codex_computer', description: schema.description, inputSchema: schema }],
  };
  const saved = '/state/thread.json';
  const previous = fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, 'utf8')) : null;
  const toolContract = createHash('sha256').update(JSON.stringify(schema)).digest('hex');
  // Codex persists dynamic tools at thread/start; resume cannot replace them.
  // Preserve older threads, but never resume an obsolete advertised contract.
  const thread = previous?.tool_contract === toolContract
    ? await rpc('thread/resume', { ...options, threadId: previous.thread_id })
    : await rpc('thread/start', options);
  threadId = thread.thread.id;
  const predecessor = previous?.thread_id !== threadId ? previous?.thread_id : previous?.previous_thread_id;
  fs.writeFileSync(saved, JSON.stringify({ thread_id: threadId, tool_contract: toolContract,
    ...(predecessor ? { previous_thread_id: predecessor } : {}),
  }), { mode: 0o600 });
  send({ kind: 'ready', ...identity, thread_id: threadId });
}

readFrames(process.stdin, message => {
  if (!initialized) {
    if (message.kind !== 'init') { stop(1); return; }
    start(message).catch(() => { send({ kind: 'fatal', error: 'Employee initialization failed' }); stop(1); });
    return;
  }
  if (message.kind === 'result') {
    const pending = waiting.get(message.id);
    if (pending) {
      clearTimeout(pending.timer); waiting.delete(message.id);
      if (message.error) pending.reject(Error(message.error)); else pending.resolve(message.result);
    }
  } else if (message.kind === 'model_start') {
    models.get(message.id)?.writeHead(message.status, { 'content-type': message.content_type });
  } else if (message.kind === 'model_chunk') {
    models.get(message.id)?.write(Buffer.from(message.data, 'base64'));
  } else if (message.kind === 'model_end') {
    const response = models.get(message.id); models.delete(message.id); response?.end();
  } else if (message.kind === 'control') {
    if (active) { send({ kind: 'control_result', id: message.id, error: 'Employee is busy' }); return; }
    computer(message.arguments).then(result => send({ kind: 'control_result', id: message.id, result }),
      error => send({ kind: 'control_result', id: message.id, error: error.message }));
  } else if (message.kind === 'prompt') {
    if (!threadId || active || typeof message.text !== 'string' || message.text.length > 32000) {
      send({ kind: 'error', error: 'Employee unavailable, busy or prompt too large' }); return;
    }
    active = true;
    rpc('turn/start', { threadId, input: [{ type: 'text', text: message.text }] }).catch(() => {
      active = false; send({ kind: 'turn_completed', status: 'failed' });
    });
  } else if (message.kind === 'stop') stop();
}, () => stop(1));
process.stdin.on('end', () => stop());
process.on('SIGTERM', () => stop());
process.on('SIGINT', () => stop());
