#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { parseArgs } = require('node:util');
const { createInterface } = require('node:readline/promises');
const installation = require('../src/installation.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const help = `Aglit Computer Use

  aglit install
  aglit init [--name "Computer name"] [--provider codex|claude|auto] [--team TEAM_ID] [--invite EMAIL]
  aglit status [--json]
  aglit enable | disable
  aglit teams
  aglit providers
  aglit invite EMAIL --team TEAM_ID
  aglit uninstall

Uninstall revokes remote access and purges this installation, including login,
settings, owned bundled plugins/helpers and local data. Mini Computer and VMs
are separate. Team invitations require backend authorization; pending invites
grant no access. A team selector never grants access to a personal computer.
`;

async function finishUninstall(receipt) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    await delay(500);
    try { process.kill(receipt.pid, 0); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      installation.purge();
      process.stdout.write(JSON.stringify({ uninstalled: true, purged: true }) + '\n'); return;
    }
  }
  throw Error('Runtime has not exited; local files preserved. Retry aglit uninstall after it quits.');
}

async function main() {
  const { values, positionals } = parseArgs({ options: { name: { type: 'string' }, provider: { type: 'string' }, team: { type: 'string' }, invite: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }, allowPositionals: true, strict: true });
  if (values.help || !positionals.length) { process.stdout.write(help); return; }
  const [command, email] = positionals;
  const options = { install: [], init: ['name', 'provider', 'team', 'invite'], status: ['json'], enable: [], disable: [], teams: [], providers: [], invite: ['team'], uninstall: [] };
  if (!Object.hasOwn(options, command) || Object.keys(values).some(key => !options[command].includes(key)) || positionals.length > (command === 'invite' ? 2 : 1)) throw Error('Invalid command or options. Run aglit --help.');
  if (values.team && !/^[A-Za-z0-9._:-]{1,128}$/.test(values.team)) throw Error('Invalid team ID');
  if (values.provider && !['auto', 'codex', 'claude'].includes(values.provider)) throw Error('Provider must be auto, codex or claude');
  const recipient = command === 'invite' ? email : values.invite;
  if (recipient && (recipient.length > 254 || !/^[^\s@*]+@[^\s@*]+\.[^\s@*]+$/.test(recipient))) throw Error('An individual invitation email address is required');
  if ((command === 'invite' || values.invite) && (!recipient || !values.team)) throw Error('Invitations require an email address and --team TEAM_ID');
  if (values.name !== undefined && (!values.name.trim() || values.name.length > 100 || /[\x00-\x1f\x7f]/.test(values.name))) throw Error('Computer name must contain 1–100 printable characters');
  const print = value => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
  if (command === 'install') { print(await installation.install()); return; }
  if (command === 'status' && !fs.existsSync(path.join(installation.root, 'installation.json'))) {
    print({ product: 'Aglit Computer Use', installed: false, running: false, enabled: false }); return;
  }
  if (command === 'uninstall' && !fs.existsSync(path.join(installation.root, 'installation.json'))) {
    if (fs.existsSync(installation.root)) installation.purgeIncomplete();
    print({ uninstalled: true, purged: true }); return;
  }
  if (command === 'uninstall' || command === 'status') {
    const pending = installation.readUninstall();
    if (pending) {
      if (command === 'uninstall') await finishUninstall(pending);
      else print({ installed: true, uninstalling: true, enabled: false });
      return;
    }
  }
  installation.readInstallation();
  const configPath = path.join(installation.profile, 'ipc/sdk-ipc.json');
  const control = (action, fields = {}) => require('../src/control.cjs').control(configPath, action, fields);
  let state;
  try { state = await control('status'); } catch (error) {
    if (command === 'status') { print({ installed: true, running: false, enabled: null, error: error.message }); process.exitCode = 1; return; }
    installation.start();
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      await delay(1000);
      try { state = await control('status'); break; } catch { /* Wait for this installed runtime's native socket. */ }
    }
    if (!state) throw Error('Computer Use did not become ready. See runtime.log in its installation directory.');
  }
  if (command === 'status') { print(state); return; }
  if (command === 'init') {
    if (!state.email) {
      await control('login');
      process.stderr.write('Complete sign-in in your browser.\n');
      const deadline = Date.now() + 5 * 60000;
      while (Date.now() < deadline) {
        await delay(1500); state = await control('status'); if (state.email) break;
      }
      if (!state.email) throw Error('Sign-in timed out. Run aglit init to resume.');
    }
    let name = values.name || state.name;
    if (!name && process.stdin.isTTY) {
      const prompt = createInterface({ input: process.stdin, output: process.stderr });
      try { name = (await prompt.question(`Computer name [${os.hostname()}]: `)).trim() || os.hostname(); } finally { prompt.close(); }
    }
    if (!name) throw Error('Provide --name for unattended setup');
    const detected = await control('providers');
    const available = detected.providers.filter(provider => provider.authenticated).map(provider => provider.provider);
    let provider = values.provider && values.provider !== 'auto' ? values.provider :
      available.includes(detected.preferred) ? detected.preferred : available.length === 1 ? available[0] : null;
    if (!provider && available.length && process.stdin.isTTY) {
      const prompt = createInterface({ input: process.stdin, output: process.stderr });
      try { provider = (await prompt.question(`Provider (${available.join(', ')}): `)).trim(); } finally { prompt.close(); }
    }
    if (!provider || !available.includes(provider)) throw Error('No provider selected with a usable login. Sign in to Codex or Claude on this computer, then rerun aglit init --provider codex|claude.');
    await control('configure', { name, provider, ...(values.team ? { teamId: values.team } : {}) });
    const permissions = await control('permissions');
    print(permissions);
    if (permissions.permissions?.supported && (permissions.permissions.screenRecording !== 'granted' || permissions.permissions.accessibility !== 'granted'))
      throw Error('Grant Screen Recording and Accessibility in System Settings, then rerun aglit init. Anywhere Access has not been enabled.');
    // An enable receipt is configuration, not proof that capture/input work.
    await control('enable');
    const connectionDeadline = Date.now() + 30000;
    do {
      state = await control('status');
      if (state.connected) break;
      await delay(1000);
    } while (Date.now() < connectionDeadline);
    print(state);
    if (!state.connected) throw Error('Anywhere Access is enabled but its connection is not ready. Check aglit status before retrying.');
    if (values.invite) print(await control('invite', { teamId: values.team, email: values.invite }));
    return;
  }
  if (command === 'invite') { print(await control('invite', { teamId: values.team, email })); return; }
  if (command === 'uninstall') {
    const result = await control('uninstall');
    if (!result?.revoked || !result?.quitting || !Number.isSafeInteger(result.pid) || result.pid <= 0) throw Error('Revocation was not confirmed; installation preserved');
    await finishUninstall(result); return;
  }
  print(await control(command));
}

main().then(() => process.exit(process.exitCode || 0), error => {
  process.stderr.write(`aglit: ${error.message}\n`); process.exit(1);
});
