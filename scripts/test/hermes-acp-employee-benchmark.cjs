// Bounded real employee test: no native execution, approvals remain in the actual MCP backend.
const fs = require('fs'),
  { spawn } = require('child_process'),
  { performance } = require('perf_hooks');
const path = require('path');
const casePath = process.argv[2],
  python = process.env.AGLIT_HERMES_PYTHON,
  sourceRoot = process.env.AGLIT_HERMES_SOURCE_ROOT;
if (!casePath || !python || !sourceRoot)
  throw Error(
    'Usage: AGLIT_HERMES_PYTHON=<venv python> AGLIT_HERMES_SOURCE_ROOT=<Hermes source> node hermes-acp-employee-benchmark.cjs <existing employee case.json> [curated|direct] [output prefix]'
  );
const c = JSON.parse(fs.readFileSync(casePath));
if (
  !c.agentId ||
  c.agentId === 'default-agent' ||
  /root/i.test(c.agentName || '') ||
  !c.sessionPath.includes('/agents/' + c.agentId + '/sessions/' + c.sessionId)
)
  throw Error('An existing non-root employee session is required');
const mode = process.argv[3] || 'curated';
if (!['curated', 'direct'].includes(mode)) throw Error('Mode must be curated or direct');
const outputPrefix = process.argv[4] || '/tmp/aglit-hermes-acp-employee-' + mode;
let seq = 0,
  buffer = '',
  current = null;
const pending = new Map(),
  events = [],
  timings = [];
const start = performance.now();
const child = spawn(python, [path.join(__dirname, 'hermes-acp-employee-host.py')], {
  cwd: c.sessionPath,
  detached: true,
  env: { ...process.env, HERMES_HOME: c.sessionPath + '/.hermes-home', AGLIT_ACP_TEST_MODE: mode },
});
child.on('exit', code => {
  for (const p of pending.values()) {
    clearTimeout(p.timer);
    p.reject(Error('ACP exited ' + code));
  }
  pending.clear();
});
const stderr = fs.createWriteStream(outputPrefix + '-stderr.log', { mode: 0o600 });
child.stderr.pipe(stderr);
function send(o) {
  child.stdin.write(JSON.stringify(o) + '\n');
}
function req(method, params) {
  let id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('Timeout ' + method));
    }, 60000);
    pending.set(id, { resolve, reject, timer });
    send({ jsonrpc: '2.0', id, method, params });
  });
}
process.on('SIGTERM', () => {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {}
  process.exit(143);
});
child.stdout.on('data', data => {
  buffer += data;
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const l = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    let o;
    try {
      o = JSON.parse(l);
    } catch {
      continue;
    }
    if (o.id && pending.has(o.id)) {
      const p = pending.get(o.id);
      pending.delete(o.id);
      clearTimeout(p.timer);
      o.error ? p.reject(Error(JSON.stringify(o.error))) : p.resolve(o.result);
    } else if (o.method === 'session/update') {
      if (o.id) send({ jsonrpc: '2.0', id: o.id, result: null });
      const u = o.params.update;
      const elapsedMs = Math.round(performance.now() - (current?.start || start));
      events.push({ turn: current?.turn, elapsedMs, update: u });
      if (current) {
        if (
          current.firstVisibleMs == null &&
          ['agent_thought_chunk', 'agent_message_chunk'].includes(u.sessionUpdate)
        )
          current.firstVisibleMs = elapsedMs;
        if (current.firstToolMs == null && u.sessionUpdate === 'tool_call')
          current.firstToolMs = elapsedMs;
      }
    } else if (o.id && o.method)
      send({
        jsonrpc: '2.0',
        id: o.id,
        error: { code: -32601, message: 'Host does not permit native tools' },
      });
  }
});
(async () => {
  try {
    const init = await req('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'Aglit actual employee ACP test', version: '1' },
    });
    const initializedMs = Math.round(performance.now() - start);
    const session = await req('session/new', { cwd: c.sessionPath, mcpServers: [] });
    const readyMs = Math.round(performance.now() - start);
    console.log(JSON.stringify({ mode, initializedMs, readyMs, sessionId: session.sessionId }));
    if (['curated', 'direct'].includes(mode))
      for (
        let turn = 1;
        turn <= (process.env.AGLIT_HERMES_BENCHMARK_GREETING_ONLY === '1' ? 2 : 4);
        turn++
      ) {
        current = { turn, start: performance.now() };
        const result = await req('session/prompt', {
          sessionId: session.sessionId,
          prompt: [
            {
              type: 'text',
              text:
                turn <= 2
                  ? 'This is a bounded no-tool greeting benchmark. Hi. Reply exactly Hi! without using tools.'
                  : 'This is a bounded real employee MCP test. Call the Aglit p1_terminal action list exactly once to count terminal windows. Include x_aglit_ai_tool_reason="Count terminal windows" in every Aglit call. Use no other Aglit actions, no title/task operations and no respond_to_user. Then answer only the count. Do not execute commands or modify files.',
            },
          ],
        });
        timings.push({
          ...current,
          start: undefined,
          totalMs: Math.round(performance.now() - current.start),
          result,
        });
        console.log(JSON.stringify(timings.at(-1)));
        current = null;
      }
  } catch (e) {
    console.log(JSON.stringify({ mode, error: e.message }));
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(outputPrefix + '-results.json', JSON.stringify({ mode, timings, events }), {
      mode: 0o600,
    });
    child.stdin.end();
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {}
    setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }, 1500);
  }
})();
