#!/usr/bin/env node
'use strict';
// One command that says whether Dev works, per Dev computer, and repairs what it can.
//
//   node scripts/dev/dev-health.cjs                 check everything once, print a table
//   node scripts/dev/dev-health.cjs --json          the same as JSON
//   node scripts/dev/dev-health.cjs --no-chat       skip the probe chats (they use model tokens)
//   node scripts/dev/dev-health.cjs --heal          also repair: restart a stopped Dev service or
//                                                   watcher, clear a default server stored as a
//                                                   company server, restart a follower that lags
//   node scripts/dev/dev-health.cjs --notify        on a new failure, open a chat with the Staging
//                                                   employee on this computer (the team sees it in
//                                                   Notifications) with the failing checks
//   node scripts/dev/dev-health.cjs --scheduled     LaunchAgent mode: recover stopped Dev services
//                                                   without changing account settings or sending chats
//   bash scripts/dev/install-dev-health.sh          install that LaunchAgent (every 5 min)
//
// Run on the canonical Dev computer (Agle). It never touches Staging or Production apps, and
// never enters a password or sign-in code: a signed-out Dev runtime is reported and left for an
// agent chat or a person.
// Exit code: 0 all pass, 1 a check failed.
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { workingTreeSnapshot } = require('./dev-source-snapshot.cjs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { values: flags } = parseArgs({ options: {
  json: { type: 'boolean' }, 'no-chat': { type: 'boolean' }, heal: { type: 'boolean' }, notify: { type: 'boolean' },
  scheduled: { type: 'boolean' }, model: { type: 'string' },
} });
const loadLimit = cores => Math.min(20, Math.max(1, cores) * 1.5);
const localLoadLimit = loadLimit(os.cpus().length);
if (flags.scheduled) {
  flags.heal = true;
  flags.notify = false;
  flags['no-chat'] = true;
  const load = os.loadavg()[0];
  if (load > localLoadLimit) {
    const message = 'One-minute host load ' + load.toFixed(2) + ' exceeds ' + localLoadLimit + '; scheduled Dev health deferred';
    console.log(flags.json ? JSON.stringify({ at: new Date().toISOString(), deferred: true, message }) : message);
    return;
  }
}
const home = os.homedir(), root = path.resolve(__dirname, '../..');
const stateFile = path.join(home, '.aglit-ai/development/dev-health.json');
const PATH = [path.join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
const env = { ...process.env, PATH };
const devices = [
  { name: 'Agle', local: true, employee: '1c5f05e0-f0a3-4ae5-b906-829bcb9da60d',
    devRoot: path.join(home, '.aglit-ai/pipeline/pdev/Aglit Computer Use'),
    services: ['ai.aglit.development.runtime', 'ai.aglit.development.renderer-server', 'ai.aglit.development.private-api',
      'ai.aglit.development.private-web', 'ai.aglit.development.tls-gateway', 'ai.aglit.development.follow-mike'],
    watcherService: 'ai.aglit.development.runtime' },
  { name: 'Mike', get host() { return 'aglit@' + require('../lib/tailnet.cjs').tailnetHost('mike'); }, employee: '7297f2a9-be96-43fc-82ba-1247b3a530f5',
    source: '/Users/aglit/aglit-ai-dev/monorepo', devRoot: '/Users/aglit/.aglit-ai/dev/local/Aglit Computer Use',
    services: ['ai.aglit.development.follower-runtime'], watcherService: 'ai.aglit.development.follower-runtime' },
];
// Staging employee on this computer that receives the failure chat.
const notifyEmployee = process.env.AGLIT_DEV_HEALTH_NOTIFY_EMPLOYEE || '56e31e1d-f5b5-42c8-b36b-de7a41424182';
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', env, timeout: options.timeout ?? 30000, maxBuffer: 1 << 26, input: options.input, cwd: options.cwd });
  return { ok: result.status === 0, out: (result.stdout || '').trim(), err: (result.stderr || '').trim(), status: result.status };
};
const sh = (device, script, timeout = 45000) => device.local
  ? run('/bin/bash', ['-s'], { input: script, timeout })
  : run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', device.host, 'bash -s'], { input: script, timeout });
const cli = device => device.local ? 'aglit-dev'
  : `env NODE_ENV=development AGLIT_DEV_SOURCE_ROOT='${device.source}' AGLIT_DEV_COMPUTER_USE_ROOT='${device.devRoot}' node '${device.source}/packages/cli/bin/aglit-dev.cjs'`;
const json = text => { try { return JSON.parse(text); } catch { return null; } };
const age = iso => { const ms = Date.now() - Date.parse(iso); return Number.isFinite(ms) ? Math.round(ms / 1000) : null; };
const span = seconds => seconds == null ? '?' : seconds < 120 ? seconds + ' s' : seconds < 7200 ? Math.round(seconds / 60) + ' min' : (seconds / 3600).toFixed(1) + ' h';
const previous = json((() => { try { return fs.readFileSync(stateFile, 'utf8'); } catch { return ''; } })()) || {};
const results = [], healed = [];
const add = (device, check, ok, detail, extra = {}) => results.push({ device: device.name, check, ok, detail: String(detail).slice(0, 400), ...extra });
const heal = (description, action, scheduledSafe = false) => {
  if (!flags.heal || (flags.scheduled && (!scheduledSafe || os.loadavg()[0] > localLoadLimit))) return false;
  try { action(); healed.push(description); return true; } catch (error) { healed.push(description + ' FAILED: ' + error.message.slice(0, 200)); return false; }
};
const uid = device => device.local ? String(process.getuid()) : '$(id -u)';
const kickstart = (device, label) => sh(device, `launchctl kickstart ${flags.scheduled ? '' : '-k '}gui/${uid(device)}/${label}`);

const target = (() => { try { return execFileSync('git', ['rev-parse', 'refs/remotes/origin/dev-swarm'], { cwd: root, encoding: 'utf8' }).trim(); } catch { return null; } })();
const targetAge = target ? Math.round(Date.now() / 1000 - Number(execFileSync('git', ['log', '-1', '--format=%ct', target], { cwd: root, encoding: 'utf8' }))) : null;

for (const device of devices) {
  // 1. Reachable, services, app, account.
  const probe = sh(device, `export PATH="${device.local ? PATH : '$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'}"
R='${device.devRoot}'
echo "===services"; for label in ${device.services.join(' ')}; do pid=$(launchctl print gui/$(id -u)/$label 2>/dev/null | awk '/^\\tpid = /{print $3}'); echo "$label \${pid:-none}"; done
echo "===load"; sysctl -n vm.loadavg hw.ncpu | tr '\n' ' '; echo
echo "===alive"; node -e "require('${device.local ? root : device.source}/packages/cli/src/control.cjs').control(process.argv[1],'update-status').then(v=>console.log(JSON.stringify({pid:v.pid,sourceEntry:v.sourceEntry})),()=>console.log('null'))" "$R/profile/ipc/sdk-ipc.json" 2>/dev/null
echo "===status"; ${cli(device)} status 2>/dev/null || { sleep 5; ${cli(device)} status 2>/dev/null; }
echo "===watch"; cat "$R/source-watch-status.json" 2>/dev/null; echo
echo "===owner"; cat "$R/source-watch.json" 2>/dev/null; echo
echo "===server"; python3 -c "import json,sys;print(json.load(open(sys.argv[1])).get('origin'))" "$R/profile/account-server.json" 2>/dev/null
echo "===follow"; cat '${device.source || '/nonexistent'}/.aglit-dev-follow.json' 2>/dev/null; echo
echo "===capture"; ${cli(device)} desktop capture 2>/dev/null | wc -c
echo "===end"`, 150000);
  if (!probe.ok && !probe.out.includes('===end')) { add(device, 'reachable', false, 'No answer over ' + (device.local ? 'the local shell' : 'SSH') + ': ' + (probe.err || 'timeout').slice(-200)); continue; }
  const part = name => (probe.out.split('===' + name + '\n')[1] || '').split('\n===')[0].trim();
  const load = /\{ ([\d.]+) [\d.]+ [\d.]+ \} (\d+)/.exec(part('load'));
  const canStartStoppedService = load && Number(load[1]) <= loadLimit(Number(load[2]));
  const services = Object.fromEntries(part('services').split('\n').filter(Boolean).map(row => row.split(' ')));
  for (const label of device.services) {
    let ok = /^\d+$/.test(services[label] || '');
    let detail = ok ? 'pid ' + services[label] : 'not running';
    if (!ok && heal(device.name + ': started ' + label, () => { if (!kickstart(device, label).ok) throw Error('launchctl kickstart refused (service not installed?)'); }, canStartStoppedService)) detail += '; restarted now';
    add(device, 'service ' + label.replace('ai.aglit.development.', ''), ok, detail);
  }
  const status = json(part('status')), alive = json(part('alive'));
  const overloaded = load && Number(load[1]) > Number(load[2]) * 2 ? ' (computer overloaded: load ' + Math.round(Number(load[1])) + ' on ' + load[2] + ' cores)' : '';
  const running = Number.isSafeInteger(alive?.pid) || status?.running === true;
  add(device, 'app running', running, running ? 'pid ' + (alive?.pid ?? status.pid) : 'Dev app does not answer its control socket');
  // The full status needs the app's storage, permissions and tunnels; on an overloaded
  // computer it can exceed the CLI's 30 s budget while the app itself is fine.
  const statusAnswered = status?.running === true;
  if (running && !statusAnswered) add(device, 'answers status', false, 'no status reply in 30 s, twice' + overloaded);
  if (!running) heal(device.name + ': restarted the Dev watcher so it starts the app', () => { if (!kickstart(device, device.watcherService).ok) throw Error('kickstart refused'); });
  let signedIn = Boolean(status?.email);
  let accountDetail = signedIn ? status.email.replace(/^(.).*(@.*)$/, '$1…$2') : statusAnswered ? 'Dev runtime has no account session' : 'unknown: status did not answer';
  const selected = part('server');
  if (statusAnswered && !signedIn && selected && selected !== 'None' && /^https:\/\/dev\.aglit\.ai$/.test(selected)) {
    accountDetail += '; its default server is stored as a company server (' + selected + '), which rejects hosted sessions';
    if (heal(device.name + ': cleared the default server stored as a company server', () => {
      const result = sh(device, `F='${device.devRoot}/profile/account-server.json'; cp -p "$F" "$F.before-dev-health-$(date -u +%Y%m%dT%H%M%SZ)" && python3 - "$F" <<'PY'
import json, os, secrets, sys
target = sys.argv[1]; temp = target + '.dev-health.tmp'
handle = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
os.write(handle, json.dumps({'origin': None, 'revision': secrets.token_urlsafe(32)}).encode()); os.close(handle); os.rename(temp, target)
PY`);
      if (!result.ok) throw Error(result.err.slice(-200));
    })) {
      const again = json(sh(device, `export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"; sleep 3; ${cli(device)} status 2>/dev/null`).out);
      signedIn = Boolean(again?.email); accountDetail += signedIn ? '; cleared, signed in again' : '; cleared, still signed out';
    }
  }
  if (statusAnswered && !signedIn) accountDetail += '. Needs a sign-in: an agent chat can do the email-code sign-in from the team inbox';
  add(device, 'signed in', signedIn, accountDetail, { needsPerson: statusAnswered && !signedIn });

  // 2. Which code runs.
  const watch = json(part('watch')), owner = json(part('owner'));
  if (!watch) add(device, 'code current', false, 'No watcher status: nothing rebuilds this Dev app');
  else {
    const seconds = age(watch.at), deferred = watch.deferred_since ? age(watch.deferred_since) : null;
    let ok = watch.state === 'serving', detail;
    if (watch.state === 'serving') detail = 'serving ' + (watch.serving === 'committed' ? 'committed source ' + String(watch.commit).slice(0, 10) + ' (the working tree does not build)' : 'the working tree') + ', built ' + span(seconds) + ' ago';
    else if (watch.state === 'building') {
      ok = deferred == null ? seconds < 900 : deferred < 300;
      detail = deferred == null ? 'building for ' + span(seconds) : 'built, waiting ' + span(deferred) + ' for the running app: ' + String(watch.message || '').slice(0, 160);
      if (!ok) heal(device.name + ': restarted a watcher stuck in "' + watch.state + '"', () => { if (!kickstart(device, device.watcherService).ok) throw Error('kickstart refused'); });
    } else if (/Source changed during|Retrying|Shared dependency changed/i.test(String(watch.message)) && seconds < 900) {
      // A commit landed mid-build; the watcher is already building again.
      ok = true; detail = 'rebuilding after a change that landed mid-build (' + span(seconds) + ' ago)';
    } else detail = watch.state + ': ' + String(watch.message || '').slice(0, 240);
    if (watch.state === 'serving' && watch.serving === 'committed') detail += '. Someone\'s uncommitted edit breaks the build: ' + String(watch.detail || '').split('\n').find(line => /error/i.test(line))?.slice(0, 160);
    add(device, 'code current', ok, detail);
  }
  if (device.source) {
    const follow = json(part('follow'));
    // The working-tree follower records Agle's local merge commit. Its ID
    // can differ even when it contains the published tip with the same tree.
    const revision = follow?.commit;
    const valid = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
    const git = (...args) => run('git', args, { cwd: root });
    const merged = valid(target) && valid(revision) && revision !== target &&
      follow.ref === 'working-tree' && git('rev-parse', 'HEAD').out === revision &&
      git('merge-base', '--is-ancestor', target, revision).ok &&
      git('diff', '--quiet', target, revision, '--').ok;
    let synced = follow?.ref !== 'working-tree';
    if (!synced && valid(follow.tree)) {
      try { synced = workingTreeSnapshot('HEAD') === follow.tree; }
      catch { /* An unreadable source snapshot cannot prove synchronization. */ }
    }
    const current = valid(revision) && valid(target) && (revision === target || merged);
    // Allow a newly published commit up to three minutes to travel.
    const ok = valid(revision) && valid(target) && synced && (current || targetAge < 180);
    const detail = !valid(revision) ? 'no valid sync receipt' : !valid(target) ? 'origin/dev-swarm unavailable' :
      'at ' + revision.slice(0, 10) + (merged ? ', includes origin/dev-swarm with identical committed files' :
        current ? ' = origin/dev-swarm' : ', origin/dev-swarm is ' + target.slice(0, 10) + ' (' + span(targetAge) + ' old)') +
      (synced ? '' : ', working files differ from the sync receipt') + ', synced ' + span(age(follow.at)) + ' ago';
    add(device, 'follows dev-swarm', ok, detail);
    if (!ok) heal('Agle: restarted the source pusher for ' + device.name, () => { if (!kickstart(devices[0], 'ai.aglit.development.follow-' + device.name.toLowerCase()).ok) throw Error('kickstart refused'); });
  }

  // 3. Screen capture, which the desktop stream is made from.
  const bytes = Number(part('capture')) || 0;
  const denied = ['screenRecording', 'accessibility'].filter(name => status?.permissions?.[name] === 'denied');
  add(device, 'screen capture', bytes > 5000, bytes > 5000 ? Math.round(bytes / 1024) + ' KB frame' : 'Dev app returned no frame (' + bytes + ' bytes)' +
    (denied.length ? '. macOS denies ' + denied.join(' and ') + ' to "' + (status.permissions.permissionOwner?.productName || 'the Dev screen-control helper') + '": a person must allow it in System Settings > Privacy & Security on ' + device.name : ''),
    { needsPerson: denied.length > 0 });
}

// 4. Console and account server answer.
for (const [name, url] of [['Console', 'https://console.dev.aglit.ai/'], ['account API', 'https://dev.aglit.ai/api/users/me']]) {
  const result = run('curl', ['-s', '-o', '/dev/null', '-m', '30', '-w', '%{http_code}', url], { timeout: 40000 });
  const code = Number(result.out) || 0;
  // The account API answers 401 without a session; any answer below 500 means it is up.
  add(devices[0], name + ' loads', code >= 200 && code < 500 && (name !== 'Console' || code < 400), 'HTTP ' + (code || 'no answer') + ' from ' + url);
}

// 5. A probe chat on each Dev computer, sent through Agle's Dev CLI like any agent would.
const chatDue = !flags['no-chat'];
if (chatDue) {
  for (const device of devices) {
    const running = results.find(row => row.device === device.name && row.check === 'app running')?.ok;
    if (!running) { add(device, 'probe chat', false, 'skipped: Dev app is not running'); continue; }
    const started = Date.now();
    const sent = run('aglit-dev', ['chats', 'send', '--employee', device.employee, ...(flags.model ? ['--model', flags.model] : []), '--message', 'Dev health probe. Reply with exactly DEV_HEALTH_OK and nothing else. Use no tools.'], { timeout: 150000 });
    const chat = /Queued chat message: ([0-9a-f-]{36})/.exec(sent.out)?.[1];
    if (!chat) { add(device, 'probe chat', false, 'could not send: ' + (sent.err || sent.out).split('\n').slice(-2).join(' ').slice(0, 300)); continue; }
    run('aglit-dev', ['chats', 'wait', chat, '--employee', device.employee, '--timeout', '120'], { timeout: 140000 });
    const reply = run('aglit-dev', ['chats', 'get', chat, '--employee', device.employee, '--json'], { timeout: 60000 });
    const result = json(reply.out);
    const ok = reply.ok && !result?.lastError && result?.messages?.[0]?.content?.trim() === 'DEV_HEALTH_OK';
    add(device, 'probe chat', ok, ok ? (flags.model || 'Employee default') + ' replied in ' + Math.round((Date.now() - started) / 1000) + ' s (chat ' + chat.slice(0, 8) + ')' : 'no reply in 120 s (chat ' + chat + '): ' + (result?.lastError || 'no matching assistant reply'));
  }
}

const failed = results.filter(row => !row.ok);
const summary = { at: new Date().toISOString(), ok: failed.length === 0, target, results, healed };
if (flags.json) console.log(JSON.stringify(summary, null, 1));
else {
  console.log('Dev health ' + summary.at + '  origin/dev-swarm ' + (target ? target.slice(0, 10) : '?'));
  for (const device of devices) {
    console.log('\n' + device.name + ' (Dev)');
    for (const row of results.filter(item => item.device === device.name)) console.log('  ' + (row.ok ? 'ok  ' : 'FAIL') + '  ' + row.check.padEnd(26) + row.detail);
  }
  if (healed.length) console.log('\nRepaired: ' + healed.join('; '));
  console.log('\n' + (failed.length ? failed.length + ' check(s) failing' : 'All checks pass') + (chatDue ? '' : ' (probe chats not run)'));
}

// Notify once per new set of failures, and again if the same ones persist for an hour.
const signature = failed.map(row => row.device + ':' + row.check).sort().join(',');
const next = { ...previous, at: summary.at, ok: summary.ok, signature, chatAt: chatDue ? Date.now() : previous.chatAt || 0,
  failures: failed.map(({ device, check, detail }) => ({ device, check, detail })) };
// One failing run can be a restart in progress; tell the team on the second in a row.
const persistent = signature && previous.signature && failed.some(row => previous.signature.split(',').includes(row.device + ':' + row.check));
if (flags.notify && persistent && (previous.notifiedSignature !== signature || Date.now() - (previous.notifiedAt || 0) > 60 * 60 * 1000)) {
  const message = ['Dev health check is failing on ' + [...new Set(failed.map(row => row.device))].join(' and ') + ' (automatic message from scripts/dev/dev-health.cjs on Agle).', '',
    ...failed.map(row => '- ' + row.device + ' (Dev), ' + row.check + ': ' + row.detail), '',
    healed.length ? 'Already tried: ' + healed.join('; ') + '.' : 'Nothing was repaired automatically.',
    'Run `node scripts/dev/dev-health.cjs --heal` in ~/Projects/monorepo on Agle to re-check. Fix the cause if you can (docs/development/dev-reliability.md lists each failure and its repair); never restart the Staging or Production apps for this. Report what you found.'].join('\n');
  const sent = run('aglit-staging', ['chats', 'send', '--employee', notifyEmployee, '--message', message], { timeout: 120000 });
  next.notifiedSignature = signature; next.notifiedAt = Date.now(); next.notifyResult = sent.ok ? 'sent' : (sent.err || sent.out).slice(-200);
  if (!flags.json) console.log('Team notified through a Staging chat: ' + next.notifyResult);
}
if (!signature) { next.notifiedSignature = ''; }
try { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile + '.tmp', JSON.stringify(next, null, 1), { mode: 0o600 }); fs.renameSync(stateFile + '.tmp', stateFile); } catch { /* State is best effort. */ }
process.exitCode = failed.length ? 1 : 0;
