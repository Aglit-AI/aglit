'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');

async function setupSsh(control, ui) {
  let status;
  try { status = await control('ssh-status'); }
  catch (error) {
    if (!/Unknown Computer Use command or field/.test(error.message)) throw error;
    ui.info('SSH setup requires an updated runtime.'); return;
  }
  if (!status.supported) {
    ui.info('SSH hosting is not supported on this platform yet.'); return status;
  }
  return status;
}

async function sshCommand(control, command, values, question, input) {
  if (command === 'list') return control('ssh-discover');
  if (['on','off'].includes(command)) throw Error('SSH follows Anywhere Access. Change Anywhere Access in local user settings.');
  if (command === 'status') return control('ssh-status');
  if (process.platform !== 'darwin') throw Error('Private SSH connections are currently qualified on macOS only.');
  const port = values['smb-port'];
  if (port !== undefined && (!/^[1-9][0-9]{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535 ||
    values.command || input !== undefined)) throw Error('Use --smb-port with a local port from 1024 to 65535 and no SSH command');
  const endpoint = { device_id: command, ...(port === undefined ? {} : { purpose: 'smb3' }) };
  let connection = await control('ssh-connect', endpoint);
  if (connection.authentication_required) {
    if (!question || !connection.challenge_id) throw Error('Remote Access security code required. Connect interactively to complete authentication.');
    const code = (await question('Remote Access security code shown on the target computer: ')).trim();
    if (!/^[0-9]{4,12}$/.test(code)) throw Error('Numeric security code required');
    connection = await control('ssh-connect', { ...endpoint, challenge_id: connection.challenge_id, code });
  }
  if (connection.authentication_required || !/^[a-f0-9-]{36}$/.test(connection.tunnel_id ?? '')) throw Error('SSH authentication did not complete');
  // ProxyCommand is interpreted by the local OpenSSH shell. Quote fixed local
  // executable paths; no user command/device value is interpolated into it.
  const quote = value => "'" + value.replace(/%/g, '%%').replace(/'/g, "'\\''") + "'";
  const proxy = [process.execPath, path.join(__dirname, 'ssh-proxy.cjs'), connection.tunnel_id].map(quote).join(' ');
  const configPath = value => '"' + value.replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const args = ['-F','/dev/null','-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes',
    '-o','UserKnownHostsFile='+configPath(connection.known_hosts_file),'-o','GlobalKnownHostsFile=/dev/null',
    '-o','IdentityAgent=none','-o','ForwardAgent=no',
    '-o','ProxyCommand='+proxy,'-i',connection.identity_file.replace(/%/g, '%%')];
  if (port !== undefined) {
    args.push('-N', '-T', '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${port}:127.0.0.1:445`);
  } else {
    args.push('-o', 'ClearAllForwardings=yes');
    if (process.stdin.isTTY && !values.command) args.push('-t');
  }
  args.push(connection.username + '@' + connection.host);
  if (values.command) args.push(values.command);
  try {
    const child = spawn('/usr/bin/ssh', args, { stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'] });
    if (input !== undefined) {
      // The chat body stays out of the remote command and process arguments.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
    const code = await new Promise((resolve,reject) => { child.once('error',reject);child.once('exit',(code,signal)=>resolve(code ?? (signal ? 130 : 1))); });
    process.exitCode = code;
    return { closed: true, exit_code: code };
  } finally { await control('ssh-close', { tunnel_id: connection.tunnel_id }).catch(() => undefined); }
}
module.exports = { setupSsh, sshCommand };
