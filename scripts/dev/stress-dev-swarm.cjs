#!/usr/bin/env node
'use strict';
// Stress test whether this computer can host a dev swarm: many agents editing and
// publishing from one shared checkout while an integration owner keeps it current.
//
//   node scripts/dev/stress-dev-swarm.cjs [--agents 6] [--rounds 5] [--readers 4]
//        [--http-requests 150] [--http-concurrency 15] [--url http://127.0.0.1:58887/health]
//        [--min-free-percent 10] [--json] [--no-checkout] [--no-http]
//
// Phases (each is skipped cleanly when it cannot run here):
//   swarm     A throwaway repository (temp dir, local bare origin) with this checkout's
//             own shared-checkout scripts. N agent processes each own one file and, every
//             round, edit it and publish with commit-owned-paths.cjs, while an integrator
//             advances the shared checkout with advance-shared-checkout.cjs. One agent also
//             commits once directly on the checkout (the mistake that stalled Agle) and
//             publishes the same change. Afterwards the checkout must equal origin, be
//             clean, have no stale files, and hold every agent's last edit.
//   checkout  Read-only: concurrent `git status` and advance dry-runs on the real
//             checkout, the operations agents and the project page run all the time.
//   http      A request burst against the Dev API health endpoint.
//   host      Load, swap and free memory sampled throughout. The run stops early when
//             free memory falls below --min-free-percent, so it never takes the Mac down.
// Nothing outside the temp directory is written. Exit 0 = passed, 1 = failed, 2 = usage.
// The project page's "Stress test" button runs this (dev-swarm-checkout.ts).
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GIT = fs.existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git';
const HERE = __dirname;
const SCRIPTS = ['git-shared-checkout.cjs', 'commit-guide.cjs', 'commit-owned-paths.cjs', 'advance-shared-checkout.cjs'];

function parseArgs(argv) {
  const opts = { agents: 6, rounds: 5, readers: 4, httpRequests: 150, httpConcurrency: 15,
    url: 'http://127.0.0.1:58887/health', minFreePercent: 10, json: false, checkout: true, http: true };
  const num = (value, name, max) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > max) throw Error(`${name} must be an integer from 0 to ${max}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--agents') opts.agents = num(argv[++i], arg, 32);
    else if (arg === '--rounds') opts.rounds = num(argv[++i], arg, 50);
    else if (arg === '--readers') opts.readers = num(argv[++i], arg, 32);
    else if (arg === '--http-requests') opts.httpRequests = num(argv[++i], arg, 5000);
    else if (arg === '--http-concurrency') opts.httpConcurrency = num(argv[++i], arg, 200);
    else if (arg === '--min-free-percent') opts.minFreePercent = num(argv[++i], arg, 90);
    else if (arg === '--url') { opts.url = argv[++i]; if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.test(opts.url)) throw Error('--url must be a local http URL'); }
    else if (arg === '--json') opts.json = true;
    else if (arg === '--no-checkout') opts.checkout = false;
    else if (arg === '--no-http') opts.http = false;
    else throw Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]);
}
const stats = values => ({ count: values.length, p50_ms: percentile(values, 0.5), p95_ms: percentile(values, 0.95), max_ms: values.length ? Math.round(Math.max(...values)) : null });

function exec(cmd, args, { cwd, env, timeout = 120_000 } = {}) {
  return new Promise(resolve => {
    const started = performance.now();
    const child = spawn(cmd, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env }, windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; if (out.length > 65536) out = out.slice(-65536); });
    child.stderr.on('data', d => { err += d; if (err.length > 65536) err = err.slice(-65536); });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('error', error => { err += String(error.message); });
    child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? 1, out, err, ms: performance.now() - started }); });
  });
}
const gitSync = (cwd, ...args) => {
  const result = spawnSync(GIT, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (result.status !== 0) throw Error(`git ${args.join(' ')}: ${String(result.stderr).trim()}`);
  return result.stdout.trim();
};

// ---- host guard ---------------------------------------------------------------
function freePercent() {
  try {
    if (process.platform === 'darwin') {
      const out = spawnSync('memory_pressure', ['-Q'], { encoding: 'utf8', timeout: 5000 }).stdout;
      const match = /free percentage:\s*(\d+)%/i.exec(out);
      if (match) return Number(match[1]);
    }
    if (process.platform === 'linux') {
      const info = fs.readFileSync('/proc/meminfo', 'utf8');
      const total = Number(/MemTotal:\s+(\d+)/.exec(info)?.[1]); const avail = Number(/MemAvailable:\s+(\d+)/.exec(info)?.[1]);
      if (total && avail) return Math.round((avail / total) * 100);
    }
  } catch { /* unknown below */ }
  return Math.round((os.freemem() / os.totalmem()) * 100);
}
function swapUsedMb() {
  if (process.platform !== 'darwin') return null;
  const out = spawnSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 5000 }).stdout;
  const match = /used = ([\d.]+)M/.exec(out || '');
  return match ? Math.round(Number(match[1])) : null;
}
function startHostMonitor(minFree) {
  const samples = [];
  const monitor = { samples, tripped: null };
  const sample = () => {
    const entry = { at: new Date().toISOString(), load1: Number(os.loadavg()[0].toFixed(2)), free_percent: freePercent(), swap_used_mb: swapUsedMb() };
    samples.push(entry);
    if (minFree && entry.free_percent < minFree && !monitor.tripped) monitor.tripped = `free memory ${entry.free_percent}% < ${minFree}%`;
  };
  sample();
  const timer = setInterval(sample, 3000);
  monitor.stop = () => { clearInterval(timer); sample(); };
  return monitor;
}
function hostSummary(monitor) {
  const s = monitor.samples;
  const swaps = s.map(x => x.swap_used_mb).filter(x => x !== null);
  return { cores: os.cpus().length, total_memory_gb: Math.round(os.totalmem() / 2 ** 30),
    max_load1: Math.max(...s.map(x => x.load1)), min_free_percent: Math.min(...s.map(x => x.free_percent)),
    swap_growth_mb: swaps.length ? swaps[swaps.length - 1] - swaps[0] : null, samples: s.length, stopped_early: monitor.tripped };
}

// ---- swarm sandbox ------------------------------------------------------------
async function swarmPhase(opts, monitor) {
  const missing = SCRIPTS.filter(name => !fs.existsSync(path.join(HERE, name)));
  if (missing.length) return { skipped: `missing ${missing.join(', ')}` };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-swarm-stress-'));
  const env = { GIT_AUTHOR_NAME: 'Swarm Stress', GIT_AUTHOR_EMAIL: 'stress@invalid', GIT_COMMITTER_NAME: 'Swarm Stress', GIT_COMMITTER_EMAIL: 'stress@invalid' };
  Object.assign(process.env, env);
  const origin = path.join(dir, 'origin.git'), shared = path.join(dir, 'shared');
  const result = { agents: opts.agents, rounds: opts.rounds, commits: 0, push_retries: 0, commit_failures: [], advances: 0,
    advance_retries: 0, advance_errors: [], auto_resolved: 0, invariants: {} };
  try {
    gitSync(dir, 'init', '-q', '--bare', '-b', 'dev-swarm', origin);
    gitSync(dir, 'clone', '-q', origin, shared);
    gitSync(shared, 'checkout', '-q', '-b', 'dev-swarm');
    gitSync(shared, 'config', 'core.hooksPath', path.join(dir, 'no-hooks'));
    fs.mkdirSync(path.join(shared, 'scripts/dev'), { recursive: true });
    for (const name of SCRIPTS) fs.copyFileSync(path.join(HERE, name), path.join(shared, 'scripts/dev', name));
    fs.mkdirSync(path.join(shared, 'agents'));
    for (let i = 0; i < opts.agents; i++) fs.writeFileSync(path.join(shared, `agents/a${i}.txt`), `agent ${i}\n`);
    gitSync(shared, 'add', '.'); gitSync(shared, 'commit', '-q', '-m', 'base');
    gitSync(shared, 'push', '-q', 'origin', 'dev-swarm');

    const node = process.execPath;
    const tool = name => path.join(shared, 'scripts/dev', name);
    const message = (i, round) => `test(stress): agent ${i} round ${round}\n\nGuide: stress-a${i} | Stress agent ${i}\n\nSynthetic swarm edit.\n\n* agents/a${i}.txt\n  Round ${round}.\n`;
    const last = new Map();
    const commitTimes = [];
    let agentsDone = false;

    const agent = async i => {
      const file = `agents/a${i}.txt`;
      for (let round = 1; round <= opts.rounds && !monitor.tripped; round++) {
        const content = `agent ${i}\n${Array.from({ length: round }, (_, r) => `round ${r + 1}`).join('\n')}\n`;
        fs.writeFileSync(path.join(shared, file), content);
        last.set(file, content);
        if (i === 0 && round === 1) {
          // The mistake that stalled Agle: a session commits on the shared checkout and
          // also publishes the same change. The advance must still converge.
          await exec(GIT, ['-C', shared, 'commit', '-q', '-m', 'local copy', '--only', '--', file], { env });
        }
        const msgFile = path.join(dir, `msg-${i}-${round}.txt`);
        fs.writeFileSync(msgFile, message(i, round));
        const run = await exec(node, [tool('commit-owned-paths.cjs'), '--branch', 'dev-swarm', '-F', msgFile, '--', file], { cwd: shared, env });
        commitTimes.push(run.ms);
        if (process.env.STRESS_DEBUG && !/Pushed /.test(run.out)) console.error(`agent ${i} round ${round} code ${run.code}: ${run.out.trim()} ${run.err.trim()}`);
        result.push_retries += (run.out.match(/push rejected/g) || []).length;
        if (run.code === 0) result.commits += /Pushed /.test(run.out) ? 1 : 0;
        else result.commit_failures.push({ agent: i, round, error: (run.err || run.out).trim().split('\n').slice(-3).join(' ').slice(0, 300) });
      }
    };
    const advanceOnce = async () => {
      const run = await exec(node, [tool('advance-shared-checkout.cjs'), '--merge', 'origin/dev-swarm'], { cwd: shared, env });
      result.auto_resolved += (run.out.match(/took the published version/g) || []).length;
      if (run.code === 0) { if (/Advanced /.test(run.out)) result.advances++; return true; }
      const text = (run.err || run.out).trim();
      // Expected under contention: a file changed mid-plan, or another git process held the index.
      if (/changed while (?:planning|advancing)|index\.lock|is held by pid|need their owner first/.test(text)) { result.advance_retries++; return false; }
      result.advance_errors.push(text.split('\n').slice(-2).join(' ').slice(0, 300));
      return false;
    };
    const integrator = async () => {
      while (!agentsDone && !monitor.tripped) {
        await exec(GIT, ['-C', shared, 'fetch', '-q', 'origin', '+refs/heads/dev-swarm:refs/remotes/origin/dev-swarm'], { env });
        await advanceOnce();
        await new Promise(r => setTimeout(r, 500));
      }
    };

    const started = performance.now();
    const loop = integrator();
    await Promise.all(Array.from({ length: opts.agents }, (_, i) => agent(i)));
    agentsDone = true;
    await loop;
    // Final convergence: the integrator catches up once nobody is editing.
    let converged = false;
    for (let attempt = 0; attempt < 5 && !converged; attempt++) {
      await exec(GIT, ['-C', shared, 'fetch', '-q', 'origin', '+refs/heads/dev-swarm:refs/remotes/origin/dev-swarm'], { env });
      converged = await advanceOnce() && gitSync(shared, 'rev-list', '--count', 'HEAD..origin/dev-swarm') === '0';
    }
    result.seconds = Math.round((performance.now() - started) / 1000);
    result.commit_latency = stats(commitTimes);

    const status = gitSync(shared, 'status', '--porcelain', '--untracked-files=no');
    const treeDiff = spawnSync(GIT, ['-C', shared, 'diff', '--quiet', 'origin/dev-swarm', 'HEAD']).status === 0;
    const lost = [...last].filter(([file, content]) => {
      const published = spawnSync(GIT, ['-C', shared, 'show', `origin/dev-swarm:${file}`], { encoding: 'utf8' }).stdout;
      return published !== content || fs.readFileSync(path.join(shared, file), 'utf8') !== content;
    }).map(([file]) => ({ file, expected: last.get(file).trim().split('\n').pop(),
      published: spawnSync(GIT, ['-C', shared, 'show', `origin/dev-swarm:${file}`], { encoding: 'utf8' }).stdout.trim().split('\n').pop(),
      on_disk: fs.readFileSync(path.join(shared, file), 'utf8').trim().split('\n').pop(),
      history: spawnSync(GIT, ['-C', shared, 'log', '--format=%s', '-8', 'origin/dev-swarm', '--', file], { encoding: 'utf8' }).stdout.trim().split('\n') }));
    const { createGit, staleFiles } = require(tool('git-shared-checkout.cjs'));
    const stale = staleFiles(createGit(shared), shared);
    result.invariants = { converged, checkout_matches_origin: treeDiff, clean: status === '', every_edit_published: lost.length === 0,
      no_stale_files: stale.length === 0, ...(lost.length ? { lost } : {}), ...(status ? { dirty: status.split('\n').slice(0, 20) } : {}) };
    result.passed = !monitor.tripped && Object.entries(result.invariants).every(([key, ok]) => typeof ok !== 'boolean' || ok) &&
      !result.commit_failures.length && !result.advance_errors.length;
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- real checkout, read-only -------------------------------------------------
async function checkoutPhase(opts, monitor) {
  let root;
  try { root = gitSync(process.cwd(), 'rev-parse', '--show-toplevel'); } catch { return { skipped: 'not in a git checkout' }; }
  const branch = spawnSync(GIT, ['-C', root, 'symbolic-ref', '-q', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const integration = 'dev-swarm';
  const hasRemote = spawnSync(GIT, ['-C', root, 'rev-parse', '-q', '--verify', `refs/remotes/origin/${integration}`]).status === 0;
  const statusTimes = [], previewTimes = [], errors = [];
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  const reader = async () => {
    for (let i = 0; i < 3 && !monitor.tripped; i++) {
      const s = await exec(GIT, ['-C', root, 'status', '--porcelain', '-uall'], { env, timeout: 180_000 });
      if (s.code === 0) statusTimes.push(s.ms); else errors.push(s.err.trim().slice(0, 200));
      if (branch === integration && hasRemote) {
        const p = await exec(process.execPath, [path.join(HERE, 'advance-shared-checkout.cjs'), '--merge', `origin/${integration}`, '--dry-run'], { cwd: root, env, timeout: 180_000 });
        // Exit 2 = conflicts listed for their owners: a valid preview, not a failure.
        if (p.code === 0 || p.code === 2) previewTimes.push(p.ms); else errors.push((p.err || p.out).trim().split('\n').pop()?.slice(0, 200));
      }
    }
  };
  await Promise.all(Array.from({ length: opts.readers }, reader));
  const result = { readers: opts.readers, branch, git_status: stats(statusTimes), advance_preview: stats(previewTimes), errors };
  // Agents wait on these all the time; past ~20 s at p95 a swarm on this checkout stalls.
  result.passed = !errors.length && (result.git_status.p95_ms ?? 0) < 20_000 && (result.advance_preview.p95_ms ?? 0) < 30_000;
  return result;
}

// ---- Dev API burst --------------------------------------------------------------
async function httpPhase(opts, monitor) {
  try { await fetch(opts.url, { signal: AbortSignal.timeout(5000) }); }
  catch { return { skipped: `no Dev API answering at ${opts.url}` }; }
  const times = [], codes = {}; let errors = 0, next = 0;
  const worker = async () => {
    while (next < opts.httpRequests && !monitor.tripped) {
      next++;
      const start = performance.now();
      try {
        const res = await fetch(opts.url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
        await res.arrayBuffer();
        codes[res.status] = (codes[res.status] ?? 0) + 1;
      } catch { errors++; }
      times.push(performance.now() - start);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.httpConcurrency) }, worker));
  const result = { url: opts.url, requests: times.length, concurrency: opts.httpConcurrency, codes, errors, ...stats(times) };
  result.passed = errors === 0 && Object.keys(codes).every(code => Number(code) < 500) && (result.p95_ms ?? 0) < 2000;
  return result;
}

async function stressDevSwarm(opts) {
  const monitor = startHostMonitor(opts.minFreePercent);
  const report = { started: new Date().toISOString(), host: os.hostname(), platform: process.platform };
  try {
    report.swarm = await swarmPhase(opts, monitor);
    report.checkout = opts.checkout && !monitor.tripped ? await checkoutPhase(opts, monitor) : { skipped: opts.checkout ? 'stopped early' : 'disabled' };
    report.http = opts.http && !monitor.tripped ? await httpPhase(opts, monitor) : { skipped: opts.http ? 'stopped early' : 'disabled' };
  } finally { monitor.stop(); }
  report.host_load = hostSummary(monitor);
  const phases = [report.swarm, report.checkout, report.http].filter(phase => !phase.skipped);
  report.passed = !monitor.tripped && phases.length > 0 && phases.every(phase => phase.passed);
  report.finished = new Date().toISOString();
  return report;
}

function printSummary(report) {
  const line = (name, phase, detail) => console.log(`${phase.skipped ? 'SKIP' : phase.passed ? 'PASS' : 'FAIL'}  ${name}: ${phase.skipped ?? detail}`);
  const s = report.swarm;
  line('swarm', s, `${s.agents} agents x ${s.rounds} rounds, ${s.commits} commits, ${s.push_retries} push retries, ` +
    `${s.advances} advances (${s.advance_retries} retried), commit p95 ${s.commit_latency?.p95_ms} ms, ${s.seconds} s; ` +
    Object.entries(s.invariants ?? {}).filter(([, v]) => typeof v === 'boolean').map(([k, v]) => `${k}=${v}`).join(' '));
  for (const failure of s.commit_failures ?? []) console.log(`      commit failed: agent ${failure.agent} round ${failure.round}: ${failure.error}`);
  for (const error of s.advance_errors ?? []) console.log(`      advance error: ${error}`);
  const c = report.checkout;
  line('checkout', c, `git status p95 ${c.git_status?.p95_ms} ms, advance preview p95 ${c.advance_preview?.p95_ms} ms (${c.readers} readers)`);
  const h = report.http;
  line('dev api', h, `${h.requests} requests at ${h.concurrency}, p50 ${h.p50_ms} ms, p95 ${h.p95_ms} ms, ${h.errors} errors ${JSON.stringify(h.codes)}`);
  const l = report.host_load;
  console.log(`host  load max ${l.max_load1} on ${l.cores} cores, free memory min ${l.min_free_percent}%, swap +${l.swap_growth_mb ?? '?'} MB${l.stopped_early ? `; STOPPED EARLY: ${l.stopped_early}` : ''}`);
  console.log(report.passed ? 'PASSED' : 'FAILED');
}

module.exports = { stressDevSwarm, parseArgs };

if (require.main === module) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (error) { console.error(`stress-dev-swarm: ${error.message}`); process.exit(2); }
  stressDevSwarm(opts).then(report => {
    if (opts.json) console.log(JSON.stringify(report, null, 2)); else printSummary(report);
    process.exitCode = report.passed ? 0 : 1;
  }, error => { console.error(`stress-dev-swarm: ${error.stack || error.message}`); process.exitCode = 1; });
}
