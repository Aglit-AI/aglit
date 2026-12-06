'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { control } = require('./control.cjs');

const vmId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const options = {
  list: ['json'],
  init: ['json', 'new', 'name', 'disk-gb'],
  start: ['json'],
  stop: ['json'],
  view: ['json'],
  ssh: ['command', 'tty'],
};

function parseVm(arguments_, values) {
  const [first, second, ...extra] = arguments_;
  const initById = vmId.test(first) && second === 'init';
  const action = initById ? 'init' : first;
  const id = initById ? first : second;
  if (!Object.hasOwn(options, action) || extra.length || (id !== undefined && !vmId.test(id)) ||
      (action === 'list' && id !== undefined) || (action === 'init' && id !== undefined && !initById) ||
      (id && (values.new || values.name !== undefined || values['disk-gb'] !== undefined)) || (values.new && !values.name) ||
      Object.keys(values).some(key => key !== 'environment' && !options[action].includes(key)))
    throw Error('Use aglit vm list|init, aglit vm VM_ID init, or aglit vm start|stop|view|ssh [VM_ID]. See aglit vm --help.');
  const diskGB = values['disk-gb'];
  if (diskGB !== undefined && (!/^[1-9][0-9]{1,3}$/.test(diskGB) || Number(diskGB) < 64 || Number(diskGB) > 1024))
    throw Error('Choose a VM disk size from 64 to 1024 GB.');
  if (values.command !== undefined && (!values.command.trim() || values.command.includes('\0')))
    throw Error('Provide a guest command for --command.');
  return {
    action,
    fields: {
      ...(id ? { id } : {}),
      ...(values.name !== undefined ? { name: values.name } : {}),
      ...(values.new ? { create: 'true' } : {}),
      ...(diskGB !== undefined ? { disk_gb: diskGB } : {}),
    },
  };
}

async function waitForVmOwner(installation, configFile) {
  // Only a missing or stopped socket permits a launch. A live owner can
  // reject the command without starting a second runtime or replaying it.
  const stopped = error => ['ENOENT', 'ECONNREFUSED'].includes(error?.code);
  try { return await control(configFile, 'vm-list'); }
  catch (error) {
    if (/Unknown Computer Use command or field/.test(error.message))
      throw Error('Update Aglit Desktop to a build with native VM commands, then retry.');
    if (!stopped(error)) throw error;
  }
  installation.start();
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await delay(1000);
    try { return await control(configFile, 'vm-list'); }
    catch (error) {
      if (!stopped(error) && !/VM management requires the local Desktop runtime/.test(error.message)) throw error;
    }
  }
  throw Error('The local Desktop VM owner could not be reached. Check Aglit status before retrying.');
}

async function ssh(connection, command, tty) {
  if (tty && !process.stdin.isTTY) throw Error('Run aglit vm ssh --tty from an interactive terminal.');
  const { executable, args } = connection ?? {};
  if (typeof executable !== 'string' || !path.isAbsolute(executable) ||
      !['ssh', 'ssh.exe'].includes(path.basename(executable).toLowerCase()) ||
      !Array.isArray(args) || args.length < 2 || args.length > 64 ||
      args.some(argument => typeof argument !== 'string' || argument.length > 4096 || /[\0\r\n]/.test(argument)) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]*@[0-9.]+$/.test(args.at(-1)))
    throw Error('Desktop returned an invalid native SSH connection.');
  const child = spawn(executable, [...args.slice(0, -1), ...(tty ? ['-t'] : []), '--', args.at(-1), ...(command === undefined ? [] : [command])],
    { stdio: 'inherit', shell: false });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (exit, signal) => resolve(exit ?? (signal === 'SIGINT' ? 130 : 1)));
  });
  process.exitCode = code;
}

async function runVm(arguments_, values, installation) {
  const { action, fields } = parseVm(arguments_, values);
  if (!fs.existsSync(path.join(installation.root, 'installation.json')))
    throw Error('Install Aglit Desktop on this computer before using aglit vm.');
  installation.readInstallation();
  const configFile = path.join(installation.profile, 'ipc', 'sdk-ipc.json');
  const list = await waitForVmOwner(installation, configFile);
  const result = action === 'list' ? list : await control(configFile, 'vm-' + action, fields);
  if (result?.ok === false) throw Error(result.reason + (result.id ? ' VM ID ' + result.id + '.' : ''));
  if (action === 'ssh') {
    await ssh(result?.value, values.command, values.tty);
    return;
  }
  if (values.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else if (action === 'list') {
    if (!Array.isArray(result?.computers)) throw Error('Desktop returned an invalid VM list.');
    for (const { id, name, state } of result.computers)
      process.stdout.write(id + '\t' + name + '\t' + state.status + '\n');
    if (result.computers.length === 0) process.stdout.write('No VMs are registered to this Desktop profile. If the VM was created in Aglit Host, keep using that app until the original VM is migrated. Run aglit vm init only to create a new VM.\n');
  } else if (action === 'view') process.stdout.write('Opened the console for ' + result.name + '.\n');
  else process.stdout.write(result.name + ' (' + result.id + ') is ' + result.status + '.\n');
}

module.exports = { runVm };
