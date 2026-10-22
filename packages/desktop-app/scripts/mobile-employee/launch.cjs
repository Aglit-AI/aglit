#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash, randomUUID } = require('node:crypto');
const { readFrames, validateControl, validateComputer } = require('./contract.cjs');
const { createPhoneController } = require('./phone.cjs');
const modelOperation = require('./model-operation.generated.json');

function privateJson(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > 1024 * 1024 || st.uid !== process.getuid() || (st.mode & 0o077)) {
      throw Error('Configuration and credentials must be private, owner-owned regular files');
    }
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally { fs.closeSync(fd); }
}

function validateBinding(binding) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding) ||
      Object.keys(binding).some(key => !['employee_id', 'platform', 'device_id', 'bridge_url', 'model'].includes(key)) ||
      !/^[a-z][a-z0-9_-]{1,63}$/.test(binding.employee_id || '') ||
      binding.platform !== 'ios' || typeof binding.device_id !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9.:_-]{3,127}$/.test(binding.device_id) ||
      !/^(?:[0-9a-fA-F]{8}-?[0-9a-fA-F]{16}|[0-9a-fA-F]{40})$/.test(binding.device_id) ||
      typeof binding.bridge_url !== 'string' ||
      (binding.model !== undefined && (typeof binding.model !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(binding.model)))) {
    throw Error('Invalid mobile employee binding');
  }
  return Object.freeze({ ...binding });
}

function containerArguments(binding, image) {
  // Device-derived name excludes a second concurrent employee on the same phone.
  const deviceHash = createHash('sha256').update('ios:' + binding.device_id.replaceAll('-', '').toLowerCase()).digest('hex').slice(0, 24);
  const bindingHash = createHash('sha256').update(JSON.stringify([
    binding.employee_id, binding.platform, binding.device_id, binding.bridge_url ?? null,
  ])).digest('hex');
  const name = 'aglit-mobile-' + deviceHash;
  const runId = randomUUID();
  const volume = 'aglit-mobile-state-' + bindingHash.slice(0, 24);
  return { name, volume, bindingHash, runId, args: [
    'run', '--rm', '-i', '--pull=never', '--name', name,
    '--label', 'ai.aglit.mobile-employee=' + binding.employee_id,
    '--label', 'ai.aglit.mobile-run=' + runId,
    '--network=none', '--read-only', '--read-only-tmpfs=false',
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=1000:1000',
    '--pids-limit=128', '--memory=1g', '--cpus=1', '--ipc=private',
    '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777',
    '--volume', volume + ':/state:U,nosuid,nodev', image,
  ] };
}

async function run(options) {
  const binding = validateBinding(privateJson(options.config));
  const spec = containerArguments(binding, options.image || 'localhost/aglit-mobile-employee:dev');
  const phoneAbort = new AbortController();
  const phone = createPhoneController(binding, {
    bridgeToken: process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '', signal: phoneAbort.signal,
  });
  const engine = options.engine || 'podman';
  const execute = promisify(execFile);
  // Refuse a missing image before contacting a phone or reading model credentials.
  await execute(engine, ['image', 'inspect', options.image || 'localhost/aglit-mobile-employee:dev'], { maxBuffer: 1024 * 1024 });
  const child = spawn(engine, spec.args, { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  const outgoing = message => {
    if (child.stdin.writable && !child.stdin.writableEnded && !child.stdin.destroyed) child.stdin.write(JSON.stringify(message) + '\n');
  };
  const output = message => process.stdout.write(JSON.stringify({ ...message, employee_id: binding.employee_id }) + '\n');
  const models = new Map(), seen = new Set();
  let phoneBusy = false, ingressFrames = 0;
  let finishing = false, failed = false, killTimer;
  const finish = (failure = false) => {
    failed ||= failure;
    if (finishing) return;
    finishing = true;
    phoneAbort.abort();
    for (const abort of models.values()) abort.abort();
    outgoing({ kind: 'stop' });
    child.stdin.end();
    killTimer = setTimeout(() => {
      // Never stop a new owner that has subsequently reused the phone's name.
      void execute(engine, ['ps', '--all', '--filter', 'label=ai.aglit.mobile-run=' + spec.runId,
        '--format', '{{.ID}}'], { timeout: 5000 }).then(({ stdout }) => {
        const id = stdout.trim();
        if (/^[a-f0-9]{12,64}$/.test(id)) return execute(engine, ['stop', '--time=1', id], { timeout: 8000 });
      }).catch(() => {});
    }, 4000);
    killTimer.unref();
  };
  const relayModel = async message => {
    if (options.control_only || models.size >= 2 || models.has(message.id) || !message.payload ||
        typeof message.payload !== 'object' || Array.isArray(message.payload) ||
        typeof message.payload.model !== 'string' ||
        (binding.model && message.payload.model !== binding.model) ||
        (!Array.isArray(message.payload.input) && typeof message.payload.input !== 'string') ||
        Buffer.byteLength(JSON.stringify(message.payload)) > modelOperation.max_request_bytes) {
      throw Error('Invalid model request');
    }
    const abort = new AbortController(); models.set(message.id, abort);
    const timeout = setTimeout(() => abort.abort(), 180000);
    let responseStarted = false;
    try {
      // The original OAuth credentials remain on the host; only this fixed
      // inference endpoint can use them. No URLs, headers or files from the worker.
      const auth = privateJson(options.auth_file || path.join(os.homedir(), '.codex/auth.json'));
      if (auth.auth_mode !== 'chatgpt' || !auth.tokens?.access_token || !auth.tokens?.account_id) {
        throw Error('An existing signed-in ChatGPT account is required');
      }
      const payload = message.payload;
      payload.store = false;
      payload.stream = true;
      // Advertise only the mobile control capability, even if a future Codex
      // release enables additional built-in tools inside the container.
      payload.tools = (Array.isArray(payload.tools) ? payload.tools : []).filter(tool =>
        tool.type === 'function' && tool.name === 'p1_codex_computer');
      const response = await fetch(modelOperation.upstream, {
        method: modelOperation.method, redirect: 'error', signal: abort.signal,
        headers: { 'content-type': 'application/json', accept: 'text/event-stream',
          authorization: `Bearer ${auth.tokens.access_token}`,
          'chatgpt-account-id': auth.tokens.account_id, originator: 'codex_cli_rs' },
        body: JSON.stringify(payload),
      });
      output({ kind: 'model_status', status: response.status });
      if (!response.ok) {
        // Never forward credential-service diagnostics or raw request bodies.
        await response.body?.cancel();
        outgoing({ kind: 'model_start', id: message.id, status: response.status, content_type: 'application/json' });
        responseStarted = true;
        outgoing({ kind: 'model_chunk', id: message.id,
          data: Buffer.from(JSON.stringify({ error: { message: 'Model account request failed: HTTP ' + response.status } })).toString('base64') });
      } else {
        outgoing({ kind: 'model_start', id: message.id, status: 200, content_type: 'text/event-stream' });
        responseStarted = true;
        let total = 0;
        for await (const bytes of response.body) {
          total += bytes.length;
          if (total > modelOperation.max_response_bytes) throw Error('Model response too large');
          outgoing({ kind: 'model_chunk', id: message.id, data: Buffer.from(bytes).toString('base64') });
        }
      }
    } catch {
      if (!responseStarted) outgoing({ kind: 'model_start', id: message.id, status: 502, content_type: 'application/json' });
    } finally {
      clearTimeout(timeout); models.delete(message.id);
      outgoing({ kind: 'model_end', id: message.id });
    }
  };
  readFrames(child.stdout, message => {
    if (finishing) return;
    if (++ingressFrames > 8192) { finish(true); return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) { finish(true); return; }
    if (['phone_control', 'model', 'model_cancel'].includes(message.kind)) {
      const allowed = message.kind === 'model_cancel' ? ['kind', 'id'] : ['kind', 'id', 'payload'];
      if (Object.keys(message).some(key => !allowed.includes(key)) ||
          typeof message.id !== 'string' || !/^[a-f0-9-]{36}$/.test(message.id)) { finish(true); return; }
    }
    if (message.kind === 'phone_control') {
      if (phoneBusy || seen.has(message.id) || seen.size >= 4096) {
        output({ kind: 'audit', receipt_id: message.id, action: 'unsupported', status: 'rejected' });
        outgoing({ kind: 'result', id: message.id, error: 'Phone busy, duplicate request or session limit reached' }); return;
      }
      try { validateControl(message.payload); } catch {
        output({ kind: 'audit', receipt_id: message.id, action: 'unsupported', status: 'rejected' });
        outgoing({ kind: 'result', id: message.id, error: 'Unsupported or invalid phone control' }); return;
      }
      seen.add(message.id); phoneBusy = true;
      output({ kind: 'audit', receipt_id: message.id, action: message.payload.action, status: 'started' });
      phone(message.payload).then(result => {
        phoneBusy = false;
        output({ kind: 'audit', receipt_id: message.id, action: message.payload.action, status: 'completed' });
        outgoing({ kind: 'result', id: message.id, result });
      }, () => {
        phoneBusy = false;
        output({ kind: 'audit', receipt_id: message.id, action: message.payload.action, status: 'failed' });
        outgoing({ kind: 'result', id: message.id, error: 'Phone operation failed or outcome unknown; view before further input' });
      });
    } else if (message.kind === 'model') {
      relayModel(message).catch(() => finish(true));
    } else if (message.kind === 'model_cancel') {
      models.get(message.id)?.abort();
    } else if (message.kind === 'ready') {
      output({ kind: 'ready', container: spec.name, thread_id: message.thread_id });
      if (options.control) outgoing({ kind: 'control', id: randomUUID(), arguments: JSON.parse(options.control) });
      else if (options.prompt) outgoing({ kind: 'prompt', text: options.prompt });
    } else if (['message', 'turn_completed', 'control_result', 'fatal', 'error'].includes(message.kind)) {
      output(message);
      if (message.kind === 'fatal') finish(true);
      else if (message.kind === 'turn_completed' && options.prompt) finish(message.status !== 'completed');
      else if (message.kind === 'control_result' && options.control) finish(Boolean(message.error));
    } else finish(true);
  }, () => finish(true));
  child.stderr.resume();
  child.stdin.on('error', () => finish(true));
  child.on('error', () => finish(true));
  const interrupt = () => finish();
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  outgoing({ kind: 'init', employee_id: binding.employee_id, binding_hash: spec.bindingHash,
    platform: binding.platform, model: binding.model, control_only: Boolean(options.control_only) });
  if (!options.prompt && !options.control) {
    readFrames(process.stdin, message => {
      if (message.kind === 'control' && Object.keys(message).every(key => ['kind', 'arguments'].includes(key))) {
        validateComputer(message.arguments);
        outgoing({ ...message, id: randomUUID() });
      } else if (message.kind === 'prompt' && typeof message.text === 'string' && message.text.length <= 32000 &&
                 Object.keys(message).every(key => ['kind', 'text'].includes(key))) outgoing(message);
      else throw Error('Unsupported employee input');
    }, () => finish(true));
    process.stdin.on('end', interrupt);
  }
  return new Promise(resolve => child.on('close', code => {
    clearTimeout(killTimer);
    phoneAbort.abort();
    for (const abort of models.values()) abort.abort();
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
    if (code && !finishing) output({ kind: 'fatal', error: 'Container runtime exited; inspect the selected container engine locally' });
    resolve(failed || code ? 1 : 0);
  }));
}

if (require.main === module) {
  const options = {};
  try {
    const flags = new Set(['config', 'engine', 'image', 'auth-file', 'prompt', 'control', 'control-only']);
    const argv = process.argv.slice(2);
    for (let i = 0; i < argv.length; i++) {
      const flag = argv[i].replace(/^--/, '');
      if (!argv[i].startsWith('--') || !flags.has(flag) || Object.hasOwn(options, flag.replaceAll('-', '_'))) throw Error('Unknown or duplicate option');
      options[flag.replaceAll('-', '_')] = flag === 'control-only' ? true : argv[++i];
    }
    if (!options.config || (options.prompt && options.control) || (options.control_only && options.prompt)) {
      throw Error('Use --config <private-json> [--prompt <text> | --control <json> [--control-only]]');
    }
    if (options.control) validateComputer(JSON.parse(options.control));
    run(options).then(code => { process.exitCode = code; }, () => {
      process.stderr.write('Mobile employee could not start. Check the private binding, container engine and locally built image.\n');
      process.exitCode = 1;
    });
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}

module.exports = { validateBinding, containerArguments, run };
