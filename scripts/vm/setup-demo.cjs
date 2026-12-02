#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { deflateSync } = require('node:zlib');
const hostCli = path.resolve(__dirname, '../../packages/cli/bin/aglit.cjs');

const usage = 'Usage: node scripts/vm/setup-demo.cjs (--vm VM_ID | --new NAME) --account EMAIL (--team-name NAME | --team-id TEAM_ID) [--invite EMAIL] [--environment production|staging|dev]';

function run(args, json = false) {
  const child = spawnSync(process.execPath, [hostCli, ...args], {
    encoding: 'utf8', stdio: ['inherit', json ? 'pipe' : 'inherit', 'inherit'], shell: false,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw Error('CLI step did not complete. Check its output before retrying.');
  return json ? JSON.parse(child.stdout) : undefined;
}

// Send this fixed workflow over the VM's pinned SSH connection. The guest uses
// its enrolled CLI launcher, and prompts keep the original terminal.
function configureGuest(config) {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const { homedir } = require('node:os');
  const root = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA, 'Aglit Customer Guest')
    : path.join(homedir(), 'Library/Application Support/Aglit Customer Guest');
  const launcher = path.join(root, 'cli-installation', 'cli-launcher.cjs');
  function cli(words, json = false) {
    const child = spawnSync(process.execPath, [launcher, ...words, ...(json ? ['--json'] : [])], {
      encoding: 'utf8',
      stdio: ['inherit', json ? 'pipe' : 'inherit', 'inherit'],
      maxBuffer: 4 * 1024 * 1024,
      shell: false,
    });
    if (child.error) throw child.error;
    if (child.status !== 0) throw Error('Guest CLI step did not complete. Check its output before retrying.');
    return json ? JSON.parse(child.stdout) : undefined;
  }
  const ensureAccount = state => {
    if (state.email && state.email.toLowerCase() !== config.account.toLowerCase())
      throw Error('The guest is signed in to a different account. The existing session was preserved.');
  };
  const listTeams = () => {
    const result = cli(['teams', 'list'], true);
    if (result.partial || !Array.isArray(result.teams)) throw Error('The complete team list is unavailable.');
    return result.teams;
  };

  let state = cli(['access', 'status'], true);
  ensureAccount(state);
  if (!state.connected || !state.deviceId) {
    cli(['init', '--server', 'default', '--auth-provider', 'email', '--account', config.account, '--anywhere-access', '--keep-team']);
    state = cli(['access', 'status'], true);
    ensureAccount(state);
  }
  if (!state.email || state.connected !== true || !state.deviceId) throw Error('Guest Anywhere Access is still pending.');

  const matches = listTeams().filter(team => config.teamId
    ? team.teamId === config.teamId
    : team.teamName?.toLowerCase() === config.teamName.toLowerCase());
  if (matches.length > 1) throw Error('Several teams match. Specify the exact team ID.');
  let team = matches[0];
  if (!team) {
    if (config.teamId) throw Error('The requested team is unavailable to the guest account.');
    team = cli(['teams', 'init', '--name', config.teamName], true);
  }
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(team.teamId || '')) throw Error('The team ID could not be verified.');
  const selectedTeamId = team.teamId;
  if (!team.agents?.some(computer => computer.deviceId === state.deviceId))
    cli(['teams', 'assign', selectedTeamId], true);
  team = listTeams().find(entry => entry.teamId === selectedTeamId);
  if (!team?.agents?.some(computer => computer.deviceId === state.deviceId))
    throw Error('The guest was not found on the requested team.');

  if (config.invite) {
    const alreadyInvited = team.members?.some(member => typeof member.email === 'string' &&
      member.email.toLowerCase() === config.invite.toLowerCase() &&
      !['expired', 'revoked', 'declined', 'rejected'].includes(member.status));
    if (!alreadyInvited) {
      const result = cli(['teams', 'invite', config.invite, '--team', team.teamId], true);
      if (result.invitationWarning) throw Error('The team is ready, but the CLI reported an invitation warning. Check the team before retrying.');
    }
  }
  console.log(JSON.stringify({ teamId: team.teamId, teamName: team.teamName, deviceId: state.deviceId, connected: true }));
}

function main() {
  const { values } = parseArgs({ options: {
    vm: { type: 'string' }, new: { type: 'string' }, account: { type: 'string' }, 'team-name': { type: 'string' },
    'team-id': { type: 'string' }, invite: { type: 'string' }, environment: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return; }
  const email = /^[^\s@]+@[^\s@]+$/;
  const vm = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const teamName = values['team-name'], teamId = values['team-id'];
  const vmName = values.new?.trim();
  const newVm = values.new !== undefined;
  if (newVm === (values.vm !== undefined) ||
      (newVm ? !vmName || vmName.length > 80 || /[\x00-\x1f\x7f]/.test(vmName) : !vm.test(values.vm)) ||
      !email.test(values.account || '') || values.account.length > 254 ||
      (values.invite !== undefined && (!email.test(values.invite) || values.invite.length > 254)) ||
      Boolean(teamName) === Boolean(teamId) ||
      (teamName && (!teamName.trim() || teamName.length > 100 || /[\x00-\x1f\x7f]/.test(teamName))) ||
      (teamId && !/^[A-Za-z0-9._:-]{1,128}$/.test(teamId)) ||
      (values.environment && !['production','staging','dev'].includes(values.environment)))
    throw Error(usage);
  if (!['darwin','win32'].includes(process.platform) || !process.stdin.isTTY)
    throw Error('Run setup from an interactive terminal on the Mac or Windows VM host.');

  const config = { account: values.account, teamName: teamName?.trim(), teamId, invite: values.invite };
  const code = '(' + configureGuest.toString() + ')(' + JSON.stringify(config) + ')';
  const packed = deflateSync(code).toString('base64');
  const program = "eval(require('node:zlib').inflateSync(Buffer.from('" + packed + "','base64')).toString())";
  // The Windows remote shell sees only a fixed expression and a Base64 payload.
  // Keep it ASCII so it fits the Windows OpenSSH command-line limit.
  const windows = "& (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) " +
    "'Aglit Customer Guest\\host-transport-v1\\node.exe') -e '" + program.replaceAll("'", "''") + "'";
  const command = process.platform === 'win32'
    ? 'powershell.exe -NoLogo -NoProfile -Command "' + windows + '"'
    : '"$HOME/Library/Application Support/Aglit Customer Guest/host-transport-v1/node" -e ' +
      "'" + program.replaceAll("'", "'\\''") + "'";
  if (process.platform === 'win32' && command.length > 7000) throw Error('The Windows guest command is too large.');
  const environment = values.environment ? ['--environment', values.environment] : [];
  let vmId = values.vm;
  if (newVm) {
    console.log('Creating or resuming VM ' + vmName + '.');
    vmId = run([...environment, 'vm', 'init', '--new', '--name=' + vmName, '--json'], true)?.id;
    if (!vm.test(vmId || '')) throw Error('Desktop did not return the initialized VM ID. Run aglit vm list before retrying.');
    console.log('Initialized VM ' + vmId + '.');
  } else {
    run([...environment, 'vm', vmId, 'init']);
  }
  run([...environment, 'vm', 'ssh', vmId, '--tty', '--command', command]);
}

try { main(); }
catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
