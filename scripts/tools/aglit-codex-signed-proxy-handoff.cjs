// Real-upstream diagnostic. Unix socket/config isolation leaves the live signer
// untouched. This does not establish migration of any named task.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { once } = require('events');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
if (process.env.AGLIT_HANDOFF_DIAGNOSTIC_DIR) {
  const root = process.env.AGLIT_HANDOFF_DIAGNOSTIC_DIR;
  const config = path.join(os.homedir(), '.aglit-ai/codex-proxy.env');
  const state = path.join(os.tmpdir(), 'aglit-codex-signed-proxy.json');
  for (const name of ['existsSync', 'readFileSync', 'writeFileSync', 'watchFile', 'unwatchFile']) {
    const original = fs[name];
    fs[name] = function(file, ...args) {
      return original.call(this, file === config ? path.join(root, 'config.env') :
        file === state ? path.join(root, 'state.json') : file, ...args);
    };
  }
  const listen = http.Server.prototype.listen;
  http.Server.prototype.listen = function(port, host, callback) {
    return listen.call(this, path.join(root, 'signer.sock'), callback);
  };
} else {
  run().catch(error => { console.error('HANDOFF_NOT_VERIFIED: ' + error.message); process.exitCode = 1; });
}
async function run() {
  const root = fs.mkdtempSync('/tmp/aglit-handoff-');
  fs.chmodSync(root, 0o700);
  const socketPath = path.join(root, 'signer.sock');
  const original = fs.readFileSync(path.join(os.homedir(), '.aglit-ai/codex-proxy.env'), 'utf8');
  const writeConfig = url => {
    const content = original.split(/\r?\n/).filter(line =>
      !/^(MODEL_WORKER_BASE_URL|AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_HOST|AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_PORT)=/.test(line)
    ).join('\n') + '\nMODEL_WORKER_BASE_URL=' + url + '\n';
    fs.writeFileSync(path.join(root, 'next.env'), content, { mode: 0o600 });
    fs.renameSync(path.join(root, 'next.env'), path.join(root, 'config.env'));
  };
  const stable = 'https://mike.tailnet.ts.net';
  writeConfig('http://mike.tailnet.ts.net:49282');
  const env = { ...process.env, AGLIT_HANDOFF_DIAGNOSTIC_DIR: root };
  for (const key of ['MODEL_WORKER_BASE_URL', 'AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_HOST', 'AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_PORT']) delete env[key];
  const child = spawn(process.execPath, ['--require', __filename, path.join(__dirname, 'aglit-codex-signed-proxy.js')],
    { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => process.stdout.write('SIGNER ' + chunk));
  child.stderr.on('data', () => process.stderr.write('SIGNER emitted stderr\n'));
  console.log('OWNED_DIAGNOSTIC_PID=' + child.pid + ' UNIX_SOCKET=' + socketPath);
  const requests = new Set();
  const request = (route, body, onChunk) => new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: route, method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json' } : {} }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; onChunk?.(chunk.toString()); });
      res.on('end', () => resolve({ status: res.statusCode, text }));
      res.on('error', reject);
    });
    requests.add(req);
    req.on('close', () => requests.delete(req));
    req.on('error', reject);
    req.setTimeout(180000, () => req.destroy(new Error('Diagnostic timeout')));
    req.end(body ? JSON.stringify(body) : undefined);
  });
  const body = text => ({ model: 'gpt-6-astra', reasoning: { effort: 'medium' }, service_tier: 'default',
    stream: true, store: false, instructions: 'Follow the user request exactly.',
    input: [{ role: 'user', content: [{ type: 'input_text', text }] }] });
  try {
    for (let i = 0; i < 100 && !fs.existsSync(socketPath); i++) await delay(100);
    console.log('INITIAL_ROUTE=' + JSON.parse((await request('/health')).text).targetBaseUrl);
    let firstDone = false;
    let notify;
    const event = new Promise(resolve => { notify = resolve; });
    const first = request('/backend-api/codex/responses', body('Write 120 distinct numbered short sentences explaining how rain forms.'), chunk => {
      if (chunk.includes('response.created') || chunk.includes('response.output_text.delta')) notify();
    }).then(result => { firstDone = true; notify(); return result; }, error => { firstDone = true; notify(); throw error; });
    first.catch(() => {});
    await event;
    if (firstDone) {
      console.log('FIRST_EARLY_RESULT=' + JSON.stringify(await first).slice(0, 1600));
      throw new Error('First request ended before handoff');
    }
    writeConfig(stable);
    let switched = false;
    for (let i = 0; i < 100; i++) {
      if (JSON.parse((await request('/health')).text).targetBaseUrl === stable) { switched = true; break; }
      await delay(100);
    }
    console.log('CONFIG_SWITCHED=' + switched + ' FIRST_STILL_STREAMING=' + !firstDone);
    if (!switched || firstDone) throw new Error('No overlapping stream handoff');
    const second = await request('/backend-api/codex/responses', body('Reply exactly STABLE_ROUTE_CONFIRMED.'));
    for (const [name, result] of [['OLD', await first], ['STABLE', second]]) {
      const completed = result.text.split('\n').filter(line => line.startsWith('data: ')).map(line => {
        try { return JSON.parse(line.slice(6)); } catch { return null; }
      }).find(item => item?.type === 'response.completed');
      console.log(name + '_STATUS=' + result.status + ' COMPLETED=' + !!completed +
        ' MODEL=' + (completed?.response?.model || '') + ' TIER=' + (completed?.response?.service_tier || ''));
      if (result.status !== 200 || !completed) throw new Error(name + ' did not complete');
    }
    console.log('REAL_SIGNED_HANDOFF_PASSED; diagnostic requests only, no named task migration claimed');
  } finally {
    for (const req of requests) req.destroy();
    const exit = once(child, 'exit');
    child.kill('SIGTERM');
    const exited = await Promise.race([exit.then(() => true), delay(10000).then(() => false)]);
    if (!exited) { child.kill('SIGKILL'); await exit; }
    console.log('OWNED_DIAGNOSTIC_EXITED code=' + child.exitCode + ' signal=' + child.signalCode);
    fs.rmSync(root, { recursive: true, force: true });
  }
}
