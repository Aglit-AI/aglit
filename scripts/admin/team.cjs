'use strict';

// Internal launcher. Only the signed-in Console can review and apply changes.
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const environments = {
  production: { cli: 'aglit', origin: 'https://console.aglit.ai' },
  staging: { cli: 'aglit-staging', origin: 'https://console.staging.aglit.ai' },
  dev: { cli: 'aglit-dev', origin: 'https://console.dev.aglit.ai' },
};
const fields = { 'add-admin': 'email', 'device-2fa': 'require', transfer: 'device' };
const help = `node scripts/admin/team.cjs [--env production|staging|dev] [--open] COMMAND
  teams                                  List teams and computers
  vms                                    Inspect local VMs without deleting data
  add-admin  --team TEAM_ID --email ADDRESS
  device-2fa --team TEAM_ID --require on|off
  transfer   --team TEAM_ID --device COMPUTER_ID

Inventory defaults to staging. Changes require --env and an exact team ID.
Print a review link or use --open on macOS. Confirm changes in the signed-in Console.`;

function inventory(command, env) {
  const { cli } = environments[env];
  const args = command === 'teams' ? ['teams', 'list', '--json'] : ['vm', 'list'];
  const result = spawnSync(cli, args, {
    encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, AGLIT_CLI_ENVIRONMENT: env },
  });
  if (result.status !== 0) throw Error('Could not read ' + command + '. Check ' + cli + ' and the selected environment.');
  if (command === 'vms') return process.stdout.write(result.stdout);
  let snapshot;
  try { snapshot = JSON.parse(result.stdout); }
  catch { throw Error('Invalid team inventory from ' + cli + '.'); }
  if (!Array.isArray(snapshot?.teams) || snapshot.partial !== false)
    throw Error('Team inventory is incomplete. Refresh Teams before making changes.');
  const teams = snapshot.teams.map(({ teamId, teamName, agents }) => ({
    teamId, teamName, computers: agents.map(({ deviceId, name }) => ({ deviceId, name })),
  }));
  console.log(JSON.stringify(teams, null, 2));
}

function main() {
  const { positionals, tokens, values } = parseArgs({
    allowPositionals: true, strict: true, tokens: true,
    options: {
      help: { type: 'boolean' }, open: { type: 'boolean' }, env: { type: 'string' },
      team: { type: 'string' }, email: { type: 'string' }, require: { type: 'string' }, device: { type: 'string' },
    },
  });
  if (!tokens.length || (tokens.length === 1 && values.help)) return console.log(help);
  if (positionals.length !== 1 || tokens.length !== Object.keys(values).length + 1)
    throw Error('Use one command and supply each option once. See --help.');
  const [command] = positionals;
  if (values.env !== undefined && !Object.hasOwn(environments, values.env))
    throw Error('Choose --env production, staging or dev.');
  if (command === 'teams' || command === 'vms') {
    if (Object.keys(values).some(key => key !== 'env')) throw Error('Inventory accepts only --env.');
    return inventory(command, values.env ?? 'staging');
  }
  if (!Object.hasOwn(fields, command)) throw Error('Unknown command. See --help.');
  const field = fields[command];
  if (!values.env || !values.team || !values[field] ||
      Object.keys(values).some(key => !['env', 'open', 'team', field].includes(key)))
    throw Error('Use ' + command + ' with --env, --team and --' + field + '. See --help.');

  const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  const value = values[field];
  if (!id.test(values.team) || (field === 'device' && !id.test(value)))
    throw Error('Provide exact team and computer IDs from the teams inventory.');
  if (field === 'require' && !['on', 'off'].includes(value)) throw Error('Use --require on or off.');
  if (field === 'email' && (value.length > 254 || !/^[A-Za-z0-9.!#$%&'+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(value)))
    throw Error('Provide one individual email address.');

  const url = new URL('/?settings=teams', environments[values.env].origin);
  url.hash = new URLSearchParams({ team: values.team, action: command, [field]: value }).toString();
  if (!values.open) console.log(url.href);
  else if (process.platform !== 'darwin' || spawnSync('/usr/bin/open', [url.href]).status !== 0)
    throw Error('Could not open the default browser. Omit --open to print the review link.');
  console.error('Review and confirm in the signed-in ' + values.env + ' Console. This command makes no changes.');
}

try { main(); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
