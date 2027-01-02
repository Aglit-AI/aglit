#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { buildRemoteBrowserRoutePath } = require('../src/console-routes.generated.cjs');
const path = require('node:path');
const os = require('node:os');
const { parseArgs } = require('node:util');
const { createInterface } = require('node:readline/promises');
function parseCommandLine() {
  const args = process.argv.slice(2);
  const offset = args[0] === '--environment' ? 2 : args[0]?.startsWith('--environment=') ? 1 : 0;
  if (args[offset] === 'server') {
    const environment = offset === 2 ? args[1] : offset === 1 ? args[0].slice('--environment='.length) : undefined;
    return { values: { environment }, serverArguments: args.slice(offset + 1) };
  }
  const native = require('../src/native-codex.cjs').splitCodexArguments(process.argv.slice(2));
  const result = parseArgs({ args: native?.aglit ?? process.argv.slice(2), options: {
    'apply-group':{type:'string'}, template:{type:'string'}, input:{type:'string',multiple:true},
    environment: {type:'string'}, file: {type:'string'}, to:{type:'string'}, run:{type:'string'}, source:{type:'string'}, bypass:{type:'boolean'}, reason:{type:'string'}, rebuild:{type:'boolean'}, 'request-id':{type:'string'}, 'expect-device':{type:'string'}, 'dry-run':{type:'boolean'},
    employee:{type:'string',multiple:true}, any:{type:'boolean'}, 'all-employees':{type:'boolean'}, task:{type:'string'}, chat:{type:'string'}, choice:{type:'string'}, message:{type:'string'}, 'source-session':{type:'string'},
    'clear-team-concurrency':{type:'boolean'},'clear-employee-concurrency':{type:'boolean'},'team-concurrency-id':{type:'string'},'team-max-concurrency':{type:'string'},'employee-concurrency-id':{type:'string'},'employee-max-concurrency':{type:'string'},'concurrency-id':{type:'string'},'concurrency-key':{type:'string'},'max-concurrency':{type:'string'},
    minutes:{type:'string'}, until:{type:'string'}, 'expected-updated-at':{type:'string'}, capacity:{type:'boolean'}, search:{type:'string'}, status:{type:'string'}, limit:{type:'string'}, cursor:{type:'string'}, last:{type:'string'}, timeout:{type:'string'},
    new:{type:'boolean'}, os:{type:'string'}, 'disk-gb':{type:'string'}, restart:{type:'boolean'}, tty:{type:'boolean'}, 'keep-team':{type:'boolean'}, repair:{type:'boolean'}, 'anywhere-access':{type:'boolean'}, 'remote-control':{type:'string'}, 'project-sync':{type:'string'}, server:{type:'string'}, 'auth-provider':{type:'string'},
    transport: { type: 'boolean' }, 'codes-file': { type: 'string' }, 'allow-ssh': { type: 'string' }, command: { type: 'string' }, 'smb-port': { type: 'string' }, 'smb-share': { type: 'string' }, 'smb-project': { type: 'string' }, 'smb-user': { type: 'string' }, connections: { type: 'string' }, attempt: { type: 'string' }, reauth: {type:'boolean'},
    harness: { type: 'boolean' }, 'accept-unsigned-windows': {type: 'boolean'}, 'migrate-existing-profile': {type:'boolean'}, application: {type: 'string'}, build: {type: 'string'},
    device: { type: 'string' }, fingerprint: { type: 'string' }, challenge: { type: 'string' }, code: { type: 'string' }, connection: { type: 'string' }, model: { type: 'string' }, 'reasoning-effort': { type: 'string' }, hints: { type: 'string' }, 'hints-file': { type: 'string' }, 'on-complete': { type: 'string' }, 'on-complete-file': { type: 'string' }, name: { type: 'string' }, provider: { type: 'string' }, account: { type: 'string' },
    'qa-window': { type: 'string' },
    website: { type: 'string' }, tab: { type: 'string' }, selector: { type: 'string' }, origin: { type: 'string' }, app: { type: 'string' }, window: { type: 'string' }, key: { type: 'string' }, kind: { type: 'string' }, query: { type: 'string' }, prompt: { type: 'boolean' },
    home: { type: 'string' }, repo: { type: 'string' }, branch: { type: 'string' }, team: { type: 'string' }, check: { type: 'boolean' }, channel: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  }, allowPositionals: true, strict: true });
  if (result.values.employee && !result.values.any) {
    if (result.values.employee.length !== 1) throw Error('Repeat --employee only with chats wait --any.');
    result.values.employee = result.values.employee[0];
  }
  return { ...result, nativeCodexArguments: native?.codex };
}
let parsedArguments;
try { parsedArguments = parseCommandLine(); require('../src/environment.cjs').configure(parsedArguments.values.environment); } catch (error) {
  // A newer managed CLI may accept an option this launcher predates, so it decides first.
  let delegated = null;
  try {
    const selected = parseArgs({ args: process.argv.slice(2), options: { environment: {type:'string'} }, allowPositionals: true, strict: false }).values.environment;
    require('../src/environment.cjs').configure(selected);
    if (!require('../src/installation.cjs').development) delegated = require('../src/updates.cjs').delegate(__filename);
  } catch { /* Report the launcher's own error below. */ }
  if (delegated !== null) process.exit(delegated);
  process.stderr.write('Invalid command or environment selection: ' + error.message + '\nRun aglit --help.\n'); process.exit(1); }
const installation = require('../src/installation.cjs');
const updates = require('../src/updates.cjs');
const { createUi, documentationHelp } = require('../src/ui.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// The command this environment installs. Help and errors written with "aglit" name it.
const launcher = installation.environment.name === 'production' ? 'aglit' : 'aglit-' + installation.environment.name;
const withLauncher = text => launcher === 'aglit' ? text : text.replace(/\baglit(?= [a-z-])/g, launcher);
function assertSetupRuntime(state) {
  if (!Number.isSafeInteger(state.setupVersion) || state.setupVersion < 2)
    throw Error('This CLI requires a newer Aglit Computer Use runtime. Run aglit update, then rerun aglit init.');
}
async function finishUninstall(receipt) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    await delay(500);
    try { process.kill(receipt.pid, 0); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      installation.purge();
      return { uninstalled: true, purged: true };
    }
  }
  throw Error('Runtime has not exited; local files preserved. Retry aglit uninstall after it quits.');
}

async function main(setup) {
  if (parsedArguments.serverArguments) {
    if (installation.miniComputer) throw Error('Use the separate Aglit CLI to manage a server.');
    process.exitCode = await require('../src/server.cjs').runServer(
      parsedArguments.serverArguments, require('../src/environment.cjs').current().name);
    return;
  }
  const { values, positionals } = parsedArguments;
  const interactive = Boolean(process.stdin.isTTY && process.stderr.isTTY && !values.json && !process.env.CI);
  if (values.version) {
    process.stdout.write(require('../package.json').version + '\n');
    return;
  }
  if (values.help || positionals[0] === 'help' || !positionals.length && !interactive) {
    const topic = positionals[0] === 'tasks' && positionals[1] === 'swarm'
      ? 'Swarm' : positionals[0] === 'help' ? positionals[1] : positionals[0];
    const summary = [
      'Aglit Computer Use', '',
      '  ' + launcher + '              Start or resume guided setup',
      '  ' + launcher + ' status       Check this computer',
      '  ' + launcher + ' console      Open the web Console',
      '  ' + launcher + ' init --help  See the setup steps',
      '  ' + launcher + ' vm --help    Choose and manage a virtual machine',
      '  ' + launcher + ' help all     Read the full command guide', '',
      'https://aglit.ai/docs/', '',
    ].join('\n');
    if (!topic && !installation.miniComputer) {
      process.stdout.write(summary);
      return;
    }
    const sections = new Map([['init', 'Set up or edit this computer'], ['setup', 'Set up or edit this computer'],
      ['install', 'Install Aglit'], ['status', 'Local app'], ['uninstall', 'Local app'], ['account', 'Local app'],
      ['rename', 'Local app'], ['ui', 'Local app'], ['update', 'Updates'], ['updates', 'Updates'], ['all', undefined]]);
    const help = documentationHelp(sections.has(topic) ? sections.get(topic) : topic, { optional: true });
    if (help === null) {
      process.stderr.write('No help for ' + JSON.stringify(topic) + '.\n\n' + summary);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(withLauncher(help));
    return;
  }
  const delegated = installation.development ? null : updates.delegate(__filename);
  if (delegated !== null) { process.exitCode = delegated; return; }
  if (positionals[0] === 'vm') {
    if (installation.miniComputer) throw Error('Run VM management on the physical computer.');
    await require('../src/vm.cjs').runVm(positionals.slice(1), values, installation, interactive);
    return;
  }
  const [requestedCommand = 'init', email, connectionId] = require('../src/command-groups.cjs').commandGroups(positionals);
  // The Windows bootstrap explicitly requests a worker window mode. The
  // public 'ui' alias still opens Console when called from a shell.
  const windowHandoff = process.platform === 'win32' &&
    ['headless', 'headed'].includes(process.env.AGLIT_CLI_UI_WINDOW);
  const command = requestedCommand === 'ui' && !windowHandoff ? 'console' : requestedCommand === 'setup' ? 'init' : requestedCommand;
  let setupUi;
  if (command === 'init' && !installation.miniComputer && positionals.length <= 1) {
    const vm = require('../src/vm.cjs');
    if (values.os !== undefined) return vm.runVm(['init'], values, installation, interactive);
    if (interactive && Object.keys(values).every(key => key === 'environment') && vm.guestOptions.length) {
      setupUi = await createUi(true);
      const target = await setupUi.setupTarget(vm.guestOptions, true);
      if (target !== 'host') {
        setupUi.finish('Setting up the virtual machine');
        return vm.runVm(['init'], { ...values, os: target }, installation, interactive);
      }
    }
  }
  const { deviceCommand, isDeviceCommand } = require('../src/devices.cjs');
  const deviceManagement = isDeviceCommand(command);
  if (installation.miniComputer && !deviceManagement && !['install','status','update','updates','init','access-status',
    'access-enable','access-disable','access-codes','teams','teams-check','team-enroll','browser'].includes(command))
    throw Error('This command is not available on a VM computer');
  if (installation.miniComputer && command === 'init' &&
      Object.keys(values).some(key => !['account','server','auth-provider','anywhere-access','keep-team','json','environment'].includes(key)))
    throw Error('VM setup accepts account and Remote Control options. Use aglit vm VM_ID init on the host for guest installation and permissions.');
  const options = {
    ...require('../src/management.cjs').options,
    'devices-discover': ['json'], 'devices-attached': ['json'], 'devices-interfaces': ['json'],
    'devices-attach': ['json'], 'devices-detach': ['json'], 'devices-register': ['file','app','window','key','name','kind','json'],
    'devices-verify': ['challenge','code','json'],
    codex: [],
    'desktop-capture': [],
    'desktop-status': ['json'], 'desktop-setup': ['json'],
    'account-server':['server','auth-provider','json'], 'access-codes': ['json'],
    'projects-mount': ['smb-port'], 'projects-list': ['team','json'], 'projects-register': ['team','name','json'], 'projects-rename': ['team','name','json'], 'projects-remove': ['team','json'],
    models: ['home','device','fingerprint','name','json','challenge','code','connection','connections','model','harness','attempt','reauth'],
    install: ['json', 'channel', 'accept-unsigned-windows', 'migrate-existing-profile', 'build'], init: ['repair', 'name', 'provider', 'account', 'server', 'auth-provider', 'json', 'channel', 'accept-unsigned-windows', 'allow-ssh', 'anywhere-access', 'remote-control', 'project-sync', 'keep-team'],
    ssh: ['command', 'smb-port', 'smb-share', 'smb-user', 'smb-project', 'json'], ui: ['json', 'channel'], status: ['json', 'transport'], update: ['check', 'channel', 'json', 'application', 'build'], updates: ['json'], rename: ['name', 'json'], console: ['device', 'employee', 'json'], teams: ['json'], 'team-enroll': ['team','codes-file','json'], pipelines: ['json'], 'pipelines-list': ['json'], 'pipelines-init': ['repo','branch','json'], 'models-accounts': ['json'], browser: ['json'], uninstall: [], 'account-reset': ['json'],
  };
  if (!Object.hasOwn(options, command) || Object.keys(values).some(key => key !== 'environment' && !options[command].includes(key)) || require('../src/command-groups.cjs').commandGroups(positionals).length > (command === 'models' ? 3 : ['approvals-approve','approvals-reject','pipelines-promote','pipelines-candidates','pipelines-deploy','pipelines-cancel','pipelines-retry','tasks-get','tasks-pause','tasks-park','tasks-cancel','tasks-assign','tasks-send','chats-get','chats-stop','chats-wait', 'updates', 'browser', 'ssh', 'projects-mount', 'projects-register', 'projects-rename', 'projects-remove', 'devices-attach', 'devices-detach', 'devices-verify'].includes(command) ? 2 : 1)) throw Error('Invalid command or options. Run aglit --help.');
  for (const key of ['remote-control', 'project-sync']) {
    if (values[key] !== undefined && !['on','off'].includes(values[key]))
      throw Error('Use --' + key + ' on|off.');
  }
  if (values['anywhere-access'] && values['remote-control'] === 'off')
    throw Error('Choose either --anywhere-access or --remote-control off.');
  const management = Object.hasOwn(require('../src/management.cjs').options,command);
  if (management) require('../src/management.cjs').validate(command,email,values);
  if (values['allow-ssh'] !== undefined) throw Error('Remove --allow-ssh. Remote Control on the target computer allows incoming SSH.');
  if (command === 'ssh' && ['on','off'].includes(email)) throw Error('To allow incoming SSH, enable Remote Control on the target computer. An enrolled client can connect with Remote Control off.');
  if (command === 'ssh' && (!email || (['on','off','status','list'].includes(email) ? values.fingerprint || values.command || ['smb-port','smb-share','smb-user','smb-project'].some(key => values[key] !== undefined) : !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(email) || values.json))) throw Error('Use aglit ssh status|list or aglit ssh DEVICE_ID [--command COMMAND].');
  if (installation.development && !management && !deviceManagement && !['devices-verify','desktop-capture','desktop-status','desktop-setup','codex','projects-mount','projects-list','projects-register','projects-rename','projects-remove','account-server','ssh','devices-list','models','status','init','models-accounts','ui','browser','teams','team-enroll','console','pipelines','pipelines-list','pipelines-init','access-codes'].includes(command)) throw Error('Source profile supports model/setup, teams, access and window commands; installed runtime management is separate');
  if (command === 'projects-rename' && !values.name) throw Error('Provide --name for the project');
  if (command === 'browser' && !['setup','status'].includes(email)) throw Error('Use aglit browser setup|status');
  if (command === 'updates' && email !== 'status') throw Error('Use aglit updates status');
  if (values.channel !== undefined && !['latest', 'embedded', 'staging'].includes(values.channel)) throw Error('Update channel must be latest, embedded or staging');
  if (values.team && !/^[A-Za-z0-9._:-]{1,128}$/.test(values.team)) throw Error('Invalid team ID');
  if (values.provider && !/^[a-z0-9._-]{1,64}$/.test(values.provider)) throw Error('Invalid provider');
  if (command === 'models') require('../src/model-connections.cjs').validateModelCommand(email,connectionId,values);
  const validEmail = value => value.length <= 254 && /^[^\s@*]+@[^\s@*]+\.[^\s@*]+$/.test(value);
  if (command !== 'chats-send' && values.account !== undefined && !validEmail(values.account)) throw Error('An individual account email address is required');
  if (command === 'console') {
    for (const field of ['employee', 'device']) {
      if (values[field] !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(values[field]))
        throw Error('Provide an exact --'+field+' ID.');
    }
  }
  if (command === 'init' && values.server !== undefined && (!values.server.trim() || values.server.length > 2048))
    throw Error('Provide an account server HTTPS origin or use --server default.');
  if (command === 'init' && values['auth-provider'] !== undefined && !/^[a-z][a-z0-9-]{0,47}$/.test(values['auth-provider']))
    throw Error('Provide an exact --auth-provider ID.');
  if (values.name !== undefined && (!values.name.trim() || values.name.length > 100 || /[\x00-\x1f\x7f-\x9f]/.test(values.name))) throw Error((command.startsWith('projects-') ? 'Repository' : command === 'tasks-create' ? 'Task' : 'Computer') + ' name must contain 1–100 printable characters');
  if (command === 'tasks-create' && values.template && values['dry-run']) {
    console.log(JSON.stringify({dryRun:true,employee:values.employee,...require('../src/management.cjs').templatePreview(values)},null,2));
    return;
  }
  if (command === 'codex') { await require('../src/native-codex.cjs').runCodex(installation, parsedArguments.nativeCodexArguments ?? []); return; }
  const ui = setupUi ?? await createUi(interactive && (!management || command === 'access-enable') && !(command === 'ssh' && !['on','off','status','list'].includes(email)));
  const installed = () => fs.existsSync(path.join(installation.root, 'installation.json'));
  if (command === 'init' && values.repair) {
    if (Object.keys(values).some(key => !['repair','json','environment'].includes(key)))
      throw Error('Use aglit init --repair [--json] without configuration-changing options.');
    const { repairSetup, unavailableRepair } = require('../src/setup-repair.cjs');
    let result;
    try { installation.readInstallation(); }
    catch { result = unavailableRepair('installation-unavailable', 'The existing installation could not be verified. Repair will not install or start it.'); }
    if (!result) {
      const configPath = path.join(installation.profile, 'ipc/sdk-ipc.json');
      const repairControl = (action, fields = {}) => require('../src/control.cjs').control(configPath, action, fields);
      const confirm = interactive ? async message => {
        const prompt = createInterface({ input: process.stdin, output: process.stderr });
        try { return /^(y|yes)$/i.test((await prompt.question(message + ' [y/N] ')).trim()); }
        finally { prompt.close(); }
      } : undefined;
      result = await repairSetup(repairControl, ui, {
        interactive, confirm, environment: installation.development ? 'dev' : installation.environment.name,
      });
    }
    ui.result(result);
    if (!result.repair.complete) process.exitCode = 1;
    ui.finish(result.repair.complete ? 'Desktop and browser prerequisites ready; actual control and inference not checked' : 'Control repair needs attention');
    return;
  }
  if (command === 'update') {
    if (values.application !== undefined) {
      if (values.check || values.channel !== undefined || values.build !== undefined) throw Error('--application requires an explicit archive and cannot be combined with --check, --channel or --build');
      if (!installed()) throw Error('Install an enrolled Desktop release before applying an application update');
      ui.result(await ui.step('Apply signed application update', () => require('../src/application-updates.cjs').applyApplication(values.application)));
      ui.finish('Application update complete'); return;
    }
    if (values.build && (values.check || values.channel)) throw Error('--build cannot be combined with --check or --channel');
    // Verify a new Windows runtime with its own CLI's signing policy.
    const cliFirst = process.platform === 'win32' && !installation.development && !values.check && !values.build;
    const result = await ui.step(values.build ? 'Activate signed local build' : values.check ? 'Check npm updates' : 'Update Aglit from npm', () => values.build ? updates.updateFromBuild(values.build) : updates.update({check: Boolean(values.check), channel: values.channel, cliFirst}));
    if (cliFirst && result.updated && result.runtimeUpdated === false && !result.runtimeStaged) {
      const delegated = updates.delegate(__filename);
      if (delegated === null) throw Error('The updated CLI could not take over the Windows runtime update');
      process.exitCode = delegated;
      return;
    }
    if (!installation.development && !values.check && !values.build && !result.updating) {
      try {
        const runtime = await control('status');
        if (runtime?.running && Number.isSafeInteger(runtime.pid) && runtime.pid > 0) updates.ensureWorker(runtime.pid);
      } catch { /* A worker restart must not change the outcome of the installed update. */ }
    }
    ui.result(result);
    ui.finish('Update check complete'); return;
  }
  if (command === 'updates') {
    if (!installed()) throw Error('Run aglit init before checking update status');
    ui.result(await updates.status());
    ui.finish('Automatic updates'); return;
  }
  if (command === 'install') {
    if (!installation.miniComputer && !values.build) setup.stage = 'DESKTOP';
    const receipt = await ui.step('Download and verify Desktop', () => installation.install(values.channel, values['accept-unsigned-windows'] === true, interactive ? ui.unsignedWindows : undefined, values['migrate-existing-profile'] === true, values.build));
    if (installation.environment.name === 'staging') await require('../src/staging-host-recovery.cjs').recoverStagingHost();
    updates.initialize(values.channel);
    if (interactive) ui.info('Desktop installed. Run aglit init to set up this computer.');
    else ui.result(receipt);
    ui.finish('Ready for setup'); return;
  }
  if (command === 'status' && !installed()) {
    ui.result({ product: 'Aglit Computer Use', environment: installation.environment.name, installed: false, running: false, enabled: false,
      ...(values.transport ? { transport: { status: 'unavailable', error: 'Desktop is not installed on this computer.' } } : {}) });
    ui.finish('Run aglit to set up this computer'); return;
  }
  if (command === 'uninstall' && !installed()) {
    if (fs.existsSync(installation.root)) installation.purgeIncomplete();
    ui.result({ uninstalled: true, purged: true }); ui.finish('Uninstalled'); return;
  }
  if ((command === 'uninstall' || command === 'status') && installed()) {
    const pending = installation.readUninstall();
    if (pending) {
      if (command === 'uninstall') await updates.stopWorker();
      ui.result(command === 'uninstall' ? await finishUninstall(pending) : { installed: true, uninstalling: true, enabled: false });
      ui.finish('Uninstall cleanup'); return;
    }
  }
  let name = values.name;
  // A Start-menu or taskbar click arrives through the signed Desktop exe, which asks for the window.
  const mode = process.env.AGLIT_CLI_UI_WINDOW === 'headed' ? 'headed' : 'headless';
  if (command === 'init') {
    if (!installed()) {
      if (installation.miniComputer) throw Error('Initialize this VM on its physical computer before running guest setup.');
      setup.stage = 'TERMINAL';
      if (!interactive && !name) throw Error('Open a terminal and run aglit init for guided setup. For unattended setup, provide --name.');
      // Desktop cannot start from an Administrator window. Say so before the
      // download instead of after it; unattended installs keep their own path.
      setup.stage = 'ELEVATED';
      if (interactive && installation.isElevatedWindows())
        throw Error('This is an Administrator window. Close it, open PowerShell without "Run as administrator", and run the install command again.');
      setup.stage = 'DESKTOP';
      await ui.step('Download and verify Desktop', () => installation.install(values.channel, values['accept-unsigned-windows'] === true, interactive ? ui.unsignedWindows : undefined));
    }
    if (!installation.miniComputer) setup.stage = 'START';
  }
  if (!installed()) throw Error('Run aglit init to install and register this computer first.');
  const installedRuntime = installation.readInstallation();
  if (!installation.development && !installation.miniComputer && ['ui', 'init'].includes(command)) {
    const recovered = await updates.recoverActivation();
    if (recovered.updating) { ui.result(recovered); ui.finish('Update in progress'); return; }
  }
  if (!installation.development && !installation.miniComputer && ['ui', 'init'].includes(command)) updates.initialize(values.channel);
  const configPath = path.join(installation.profile, 'ipc/sdk-ipc.json');
  function assertGuestRuntime(state) {
    if (installation.miniComputer &&
        (!state.running || state.miniComputerOwnerSha256 !== installation.miniComputer.ownerSha256 ||
          state.version !== installedRuntime.version))
      throw Error('The original VM runtime is still starting. Check the VM on its physical computer, then retry.');
  }
  const control = (action, fields = {}, sdkRequest, readTimeoutMs) => require('../src/control.cjs').control(configPath, action, fields, sdkRequest, readTimeoutMs);
  const modelQuestion = interactive ? async text => {
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    try { return await prompt.question(text); } finally { prompt.close(); }
  } : undefined;
  if (management && command !== 'access-enable') {
    if (command === 'tasks-send') process.stderr.write('Deprecated: use aglit messages send --task TASK_ID instead.\n');
    const verifyGuest = installation.miniComputer ? assertGuestRuntime : undefined;
    const result = await require('../src/management.cjs').managementCommand(configPath,control,command,email,values,modelQuestion,verifyGuest);
    if (result.forwarded) return;
    if (command === 'soul-get' && !values.json) process.stdout.write(result.systemPrompt);
    else if (values.json) ui.result(result);
    else process.stdout.write(require('../src/management.cjs').format(command,result));
    if (['messages-send','tasks-send'].includes(command) && !result.queued) process.exitCode = 1;
    if (command === 'teams-check' && result.verified !== true) process.exitCode = 1;
    if (command === 'tasks-swarm' && result.partial) process.exitCode = 2;
    if (command === 'tasks-get' && !result.task && result.tasks?.length !== 1) process.exitCode = 1;
    if (command === 'chats-wait' && !result.forwarded) process.exitCode = {finished:0,attention:0,blocked_or_failed:2,timeout:124}[result.outcome];
    return;
  }
  if (['desktop-status','desktop-setup'].includes(command)) {
    const result = await require('../src/screen-control.cjs').screenControlCommand(control, command.slice('desktop-'.length), {environment: installation.development ? 'dev' : installation.environment.name});
    ui.result(result);
    ui.finish(result.ready ? 'Screen Control ready' : result.supported ? 'Screen Control setup required' : 'Screen Control platform status');
    if (result.supported && !result.ready) process.exitCode = 1;
    return;
  }
  if (command === 'desktop-capture') {
    const result = await control('capture-display');
    if (typeof result?.jpeg !== 'string') throw Error('Desktop capture returned no image');
    const frame = Buffer.from(result.jpeg, 'base64');
    if (frame.length < 4 || frame[0] !== 0xff || frame[1] !== 0xd8 ||
        frame[frame.length - 2] !== 0xff || frame[frame.length - 1] !== 0xd9)
      throw Error('Desktop capture returned an invalid JPEG');
    process.stdout.write(frame);
    return;
  }
  let state;
  try { state = await control('status'); } catch (error) {
    if (command === 'status') {
      ui.result({ product: 'Aglit Computer Use', installed: true, running: false, enabled: null, error: error.message,
        ...(values.transport ? { transport: { status: 'unavailable', error: 'The Desktop runtime could not be reached.' } } : {}) });
      ui.finish('Runtime stopped'); process.exitCode = 1; return;
    }
    if (installation.miniComputer) throw Error('Start this VM on its physical computer, then retry. For a Desktop-managed VM, use aglit vm start VM_ID.');
    state = await ui.step('Start Desktop in the background', async () => {
      // A stopped legacy runtime can make its first npm migration here without
      // terminating active work or relying on handoff commands it predates.
      if (updates.state().automatic && updates.runtimeStopped(installation.readInstallation())) {
        try { await updates.update({beforeDesktopStart: true}); } catch {
          if (fs.existsSync(path.join(installation.root, 'update-transaction.json')) || fs.existsSync(path.join(installation.root, 'update-activation.json'))) {
            const recovered = await updates.recoverActivation(); if (recovered.updating) throw Error('An update is still active; retry aglit ui after it finishes');
          }
          ui.info('Automatic update deferred; starting the installed Desktop.');
        }
        try { const current = await control('status'); if (current.running) return current; } catch { /* No update started Desktop. */ }
      }
      installation.start();
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        await delay(1000);
        try { return await control('status'); } catch { /* Wait for this installation's authenticated native socket. */ }
      }
      throw Error('Computer Use did not become ready. See runtime.log in its installation directory.');
    });
  }
  if (command !== 'status') assertGuestRuntime(state);
  if (!installation.development && state.running && ['status', 'ui', 'init'].includes(command)) updates.rememberStatus(state);
  if (!installation.development && !installation.miniComputer && state.running && ['status', 'ui', 'init'].includes(command)) {
    // A Host-managed mini computer on this same computer is superseded by this installation.
    try { await require('../src/superseded-mini-computer.cjs').retireSupersededMiniComputer(installation, state); }
    catch (error) { process.stderr.write(`aglit: superseded mini computer was not retired: ${error.message}\n`); }
  }
  if (process.platform === 'win32' && !installation.development && !installation.miniComputer && state.running && ['status', 'ui'].includes(command)) {
    // Once per installed runtime: move the sign-in entry to the signed exe and retarget old shortcuts.
    try { updates.refreshWindowsLaunchers(state); } catch { /* Startup refresh must not block the command. */ }
  }
  if (!installation.development && state.running && (!installation.miniComputer || command === 'status')) {
    if (['ui', 'init'].includes(command)) updates.ensureWorker(state.pid);
    else {
      // An updater restart must not block the command, but it must not fail silently.
      try { updates.ensureWorker(state.pid); } catch (error) { process.stderr.write(`aglit: automatic updates are not running: ${error.message}\n`); }
    }
  }
  if (command === 'projects-mount') {
    const fields = { project_id: email, ...(interactive ? { foreground: 'true' } : {}) };
    let project = await control('projects-mount-source', fields);
    if (project.authentication_required && interactive && project.challenge_id) {
      const code = await ui.projectAccessCode();
      project = await control('projects-mount-source', { ...fields, challenge_id: project.challenge_id, code });
    }
    if (project.authentication_required) throw Error('Open this project interactively to verify Remote Control on its source.');
    const port = values['smb-port'] || String(await require('../src/smb-project-mount.cjs').availablePort());
    await require('../src/ssh.cjs').sshCommand(control, project.device_id, { 'smb-project': email, 'smb-port': port }, interactive ? ui.projectAccessCode : undefined);
    return;
  }
  if (command === 'ssh') {
    const result = await require('../src/ssh.cjs').sshCommand(control,email,values,interactive ? ui.projectAccessCode : undefined);
    if (['on','off','status','list'].includes(email)) { ui.result(result); ui.finish('SSH settings'); }
    return;
  }
  if (command === 'projects-list' || command === 'projects-register' || command === 'projects-rename' || command === 'projects-remove') {
    const result = await control(command, {...(values.team ? {teamId:values.team} : {}),
      ...(command !== 'projects-list' ? {path:path.resolve(email)} : {}),...(values.name?{name:values.name}:{})});
    ui.result(result); ui.finish(command === 'projects-register' ? 'Project initialized with sync enabled' : command === 'projects-rename' ? 'Project renamed across devices' : command === 'projects-remove' ? 'Project removed; local files retained' : 'Registered projects'); return;
  }
  if (command === 'models') {
    ui.result(await require('../src/model-connections.cjs').modelCommand(control,email,connectionId,values,modelQuestion,interactive ? ui.modelConnection : undefined,state.setupRepair));
    ui.finish('Model connections'); return;
  }
  if (command === 'models-accounts') { const view=await require('../src/model-connections.cjs').listModelConnections(control,true);ui.result({accounts:view.connections.filter(value=>value.kind==='local'&&!value.id.startsWith('local:team-pool:')),warnings:view.warnings||[]});ui.finish('Model accounts');return; }
  function withBrowserHint(browser) {
    if (browser?.connected === true ||
        command === 'status' && require('../src/setup-readiness.cjs').isEnrolledClient(state)) return browser;
    const cli = installation.development ? 'aglit-dev' : installation.environment.name === 'staging' ? 'aglit-staging' : 'aglit';
    const hint = 'Open Google Chrome in the original profile. Run ' + cli +
      ' browser setup to install or enable the Aglit AI extension. If enabled, open the extension, then verify with ' +
      cli + ' browser status.';
    return { ...browser, hint };
  }
  if (command === 'status') {
    const transport = values.transport
      ? await control('transport-status').catch(() => ({
        status: 'unavailable', error: 'The running Desktop did not provide transport diagnostics.',
      }))
      : undefined;
    const browser = await control('browser-status').catch(() => undefined);
    ui.result({ ...state, ...(transport ? { transport } : {}), browser: withBrowserHint(browser ?? {
      connected: null, detectionAvailable: false, error: 'Chrome extension status unavailable.',
    }) });
    ui.finish('Computer status'); return;
  }
  if (command === 'access-enable') {
    const result = await require('../src/setup-readiness.cjs').completeAnywhereAccess(control, ui, state, {interactive});
    ui.result(result);
    if (result.setup?.complete === false) process.exitCode = 1;
    ui.finish(result.connected ? 'Remote Control connected' : 'Remote Control setup pending');
    return;
  }
  if (command === 'access-codes') {
    const codes = require('../src/access-codes.cjs');
    if (!interactive) { ui.result(await control('remote-codes')); ui.finish('Verification codes'); return; }
    await codes.watchAccessCodes(control, ui); return;
  }
  if (command === 'browser') {
    ui.result(email === 'status' ? withBrowserHint(await control('browser-status')) : await require('../src/browser-setup.cjs').setupBrowser(control, ui, interactive, {environment: installation.development ? 'dev' : installation.environment.name}));
    ui.finish('Browser extension'); return;
  }
  if (command === 'devices-verify') {
    if (!email || !/^[A-Za-z0-9._:-]{1,128}$/.test(email)) throw Error('Use aglit devices verify DEVICE_ID [--challenge ID --code CODE]');
    if (Boolean(values.challenge) !== Boolean(values.code)) throw Error('Provide --challenge and --code together');
    // The code is read on the target computer by the user; it is never stored.
    ui.result(await control('devices-verify', { device_id: email, ...(values.challenge ? { challenge_id: values.challenge, code: values.code } : {}) }));
    ui.finish('Device verification'); return;
  }
  if (deviceManagement) {
    ui.result(await deviceCommand(control, command, email, values));
    ui.finish('Employee devices'); return;
  }
  if (command === 'console') {
    const environment = installation.development ? 'dev' : installation.environment.name;
    const result = await require('../src/browser-setup.cjs').openConsole(control, environment, values);
    ui.result(result);
    ui.finish('Opened Aglit Console');
    return;
  }
  if (command === 'rename') {
    if (!values.name) throw Error('Provide --name to rename this computer');
    ui.result(await control('configure', { name: values.name })); ui.finish('Computer renamed'); return;
  }
  if (command === 'team-enroll') {
    if (!values.team) throw Error('Provide --team TEAM_ID. Run once to request one code, then provide --codes-file with one computer ID and its code.');
    let codes = '{}';
    if (values['codes-file']) {
    const file = require('node:path').resolve(values['codes-file']);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 8192 ||
      process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error('Security-code file must be private to this OS account');
    codes = fs.readFileSync(file, 'utf8');
    }
    const result = await control('enroll-team', { teamId: values.team, codes });
    ui.result(result);
    ui.finish(result.complete ? 'This client is enrolled in the team.' : 'Approve sign-in on a notified computer, then provide its device ID and code with --codes-file.');
    return;
  }
  if (command === 'pipelines-list' || command === 'pipelines-init') {
    let fields = {};
    if (command === 'pipelines-init') {
      const repositoryUrl = values.repo || require('node:child_process').execFileSync('git', ['remote','get-url','origin'], {encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
      fields = { repository_url: repositoryUrl, branch: values.branch || 'master' };
    }
    const result = await control(command, fields);
    ui.result(result); ui.finish(command === 'pipelines-init' ? 'Repository polling configured' : 'Pipelines'); return;
  }
  if (command === 'teams' || command === 'pipelines') {
    const result = await ui.step(command === 'teams' ? 'Load your teams' : 'Load authorized pipeline devices', () => control(command));
    if (interactive) ui[command](result); else ui.result(result);
    ui.finish(command === 'teams' ? 'Your teams' : 'Your pipelines'); return;
  }
  if (command === 'ui') {
    const window = await control('window', { mode });
    state = { ...state, ...window };
    ui.result(state); ui.finish(mode === 'headed' ? 'Desktop window opened' : 'Running in the background'); return;
  }
  if (command === 'account-server') {
    let result;
    if(values.server!==undefined)result=await control('account-server',{operation:'set',server_url:values.server});
    if(values['auth-provider'])result=await control('account-server',{operation:'sign-in',provider_id:values['auth-provider']});
    result??=await control('account-server',{operation:'get'});
    if(result.userCode)ui.info(`Enter this code on the sign-in page: ${result.userCode}`);
    ui.result(result);ui.finish(values['auth-provider']?'Complete company sign-in in your browser':'Account server');return;
  }
  if (command === 'init') {
    if (installation.miniComputer) {
      if (state.teamRegistrationVersion !== 1)
        throw Error('Update the VM runtime before setting up its account and team.');
    } else {
      setup.stage = 'VERSION';
      assertSetupRuntime(state);
    }
    if (!installation.miniComputer && state.localPreferencesVersion !== 1)
      throw Error('Update the native app before choosing Remote Control and Project Sync.');
    if (installation.miniComputer && (values['remote-control'] === 'off' || values['project-sync'] === 'off'))
      throw Error('These opt-outs need the desktop CLI. Run aglit init on the computer joining the network.');
    // Preserve a local opt-out across authentication and server selection.
    const savedRemoteOff = state.remoteControlEnabled === false;
    const savedSyncOff = state.projectSyncEnabled === false;
    if (!installation.miniComputer && values['remote-control'] === 'off' && state.remoteControlEnabled !== false) {
      state = await control('disable', state.email && state.deviceId ? {expectedDeviceId: state.deviceId} : {});
      if (state.remoteControlEnabled !== false) throw Error('Remote Control could not be disabled before sign-in.');
    }
    // An explicit opt-out must take effect even if sign-in is cancelled.
    if (!installation.miniComputer && values['project-sync'] === 'off' && !savedSyncOff) {
      state = await control('project-sync', {enabled: 'false'});
      if (state.projectSyncEnabled !== false) throw Error('Project Sync could not be disabled before sign-in.');
    }
    // Before sign-in, so the computer's first registration can say whether an AI coding agent ran setup.
    require('../src/setup-source.cjs').recordSetupSource(installation.profile);
    const { selectSetupAccountServer, setupAccount } = require('../src/setup-account.cjs');
    if (setup.stage) setup.stage = 'SERVER';
    const server = await selectSetupAccountServer(control, ui, state, {
      interactive, origin: values.server, providerId: values['auth-provider'],
      offerSetupMode: installation.environment.name === 'production' && !installation.miniComputer &&
        !values.account && !values['anywhere-access'],
    });
    if (setup.stage) setup.stage = 'SIGNIN';
    state = await setupAccount(control, ui, server.state, {
      interactive, expectedEmail: values.account, accountServer: server.accountServer, providerId: values['auth-provider'],
      accountChoice: server.accountChoice,
    });
    if (values['anywhere-access'] && !state.email) throw Error('Sign in to Aglit before enabling Remote Control. Rerun aglit init --account EMAIL --anywhere-access.');
    // Setup needs an Aglit account. Without one, saving the computer's settings failed minutes
    // later with "account session expired", though nobody had ever signed in. Say so now.
    if (!state.email && !installation.miniComputer)
      throw Error('This computer is not signed in to Aglit. Open a terminal and run aglit init to sign in, or rerun with --account EMAIL to sign in through this computer\'s browser.');
    if (setup.stage) setup.stage = 'ACCESS';
    const choice = async (key, label, saved) => {
      if (values[key] !== undefined) return values[key] === 'on';
      const fallback = saved !== false;
      if (!modelQuestion) return fallback;
      for (;;) {
        const answer = (await modelQuestion(label + (fallback ? ' [Y/n] ' : ' [y/N] '))).trim();
        if (!answer) return fallback;
        if (/^(y|yes|n|no)$/i.test(answer)) return /^y/i.test(answer);
      }
    };
    const requestedAnywhereAccess = Boolean(state.email && (installation.miniComputer || values['anywhere-access'] ||
      await choice('remote-control', 'Allow remote control of this computer? Choose No to control other computers only.', savedRemoteOff ? false : state.remoteControlEnabled)));
    let enrolledClient;
    if (!installation.miniComputer) {
      const projectSyncEnabled = await choice('project-sync', 'Enable Project Sync for registered folders on this computer?', savedSyncOff ? false : state.projectSyncEnabled);
      const account = state.accountSession;
      const checkAccount = next => {
        if (!account || next.accountSession !== account || next.email !== state.email ||
            (state.deviceId && next.deviceId !== state.deviceId)) throw Error('Account or computer changed during setup.');
        return next;
      };
      if (!requestedAnywhereAccess && state.remoteControlEnabled !== false)
        state = checkAccount(await control('disable', state.deviceId ? {expectedDeviceId: state.deviceId} : {}));
      if (state.projectSyncEnabled !== projectSyncEnabled)
        state = checkAccount(await control('project-sync', {enabled: String(projectSyncEnabled)}));
      if (state.projectSyncEnabled !== projectSyncEnabled || (!requestedAnywhereAccess && state.enabled !== false))
        throw Error('Local settings did not persist. Check the tray before retrying.');
      if (!requestedAnywhereAccess) {
        state = checkAccount(await control('enroll-client'));
        if (!require('../src/setup-readiness.cjs').isEnrolledClient(state)) throw Error('Client enrollment was not verified.');
        enrolledClient = state;
      }
    }
    if (requestedAnywhereAccess && !installation.miniComputer) await requestSetupPermissions();
    if (requestedAnywhereAccess) {
      if (setup.stage) setup.stage = 'ACCESS';
      state = await require('../src/setup-readiness.cjs').completeAnywhereAccess(control, ui, state, {interactive});
    }
    if (installation.miniComputer) {
      const connected = Boolean(state.email && state.enabled === true && state.connected === true && state.deviceId);
      const registrationTeam = connected && !values['keep-team']
        ? await require('../src/setup-team.cjs').confirmSetupTeam(control, ui, state, interactive) : undefined;
      if (registrationTeam) state = { ...state, teamId: registrationTeam.teamId };
      const accessPending = requestedAnywhereAccess && !connected;
      let browser;
      if (process.platform === 'darwin') {
        const desktop = require('../src/screen-control.cjs').inspectScreenControl(state, installation.environment.name);
        if (!desktop.ready) throw Error('Desktop control is unavailable. Run aglit vm VM_ID init on the original host.');
        browser = await control('browser-status');
        if (browser?.connected !== true) throw Error('Chrome is disconnected. Run aglit vm VM_ID init on the original host.');
      }
      ui.result({ ...state, ...(browser ? {browser} : {}), ...(registrationTeam ? { registrationTeam } : {}), setup: {
        ...(accessPending ? state.setup : { complete: true, scope: connected ? 'anywhere-access' : 'local' }),
        endToEndAcceptance: 'not-checked',
      } });
      if (accessPending && values['anywhere-access']) process.exitCode = 1;
      if (!accessPending) await require('../src/browser-setup.cjs').showSetupNextSteps(control, ui, {
        interactive, connected, environment: installation.environment.name, openBrowser: false,
      });
      ui.finish(accessPending ? 'Remote Control setup pending' : connected ? 'Remote Control connected' : state.email ? 'Signed in to Aglit' : 'VM is signed out');
      return;
    }
    const useAnywhereAccess = Boolean(requestedAnywhereAccess && state.email && state.enabled === true && state.connected === true && state.deviceId &&
      state.setup?.complete !== false);
    const accessPending = requestedAnywhereAccess && !useAnywhereAccess;
    const pendingAccess = accessPending ? { requiresLocalApproval: state.requiresLocalApproval === true,
      setup: state.setup } : undefined;
    setup.stage = 'SETTINGS';
    if (!values.name && interactive) name = await ui.name(state.name || os.hostname());
    name ||= state.name;
    if (!name) throw Error('Open a terminal and run aglit init for guided setup. For unattended setup, provide --name.');
    // The remote catalog alone allows 10 seconds. Leave room for the native
    // handshake and local accounts before deferring model setup.
    const setupControl = (action, fields) => action === 'models-list'
      ? ui.step('Look for connected model accounts', () => require('../src/control.cjs').control(configPath, action, fields, undefined, 15_000))
      : control(action, fields);
    setup.stage = 'MODEL';
    // An outbound client uses the target's models. Preserve any existing local selection.
    const clientOnly = Boolean(enrolledClient);
    const selected = clientOnly && !values.provider ? undefined
      : await require('../src/model-connections.cjs').chooseModelConnection(setupControl, { provider: values.provider, question: modelQuestion, allowDeferred: true, localOnly: !useAnywhereAccess, ...(interactive ? { selectChoice: ui.modelConnection } : {}) });
    for (const warning of selected?.view.warnings || []) ui.info(warning);
    setup.stage = 'SETTINGS';
    await ui.step('Save computer settings', () => control('configure', { name,
      ...(selected?.connectionId ? { model_connection_id: selected.connectionId,
        ...(selected.modelId ? {model_id:selected.modelId,provider:selected.provider} : {}) } : values.provider && !selected?.unavailable && values.provider !== 'auto' ? { provider: values.provider } : {}) }));
    setup.stage = 'VERIFY';
    state = await control('status');
    if (!installation.development) updates.rememberStatus(state);
    if (useAnywhereAccess && (typeof state.deviceId !== 'string' || !state.deviceId)) throw Error('Registration returned no device ID. Check aglit status before retrying.');
    setup.stage = 'TEAM';
    const registrationTeam = (useAnywhereAccess || (clientOnly && state.clientEnrolled)) && !values['keep-team']
      ? await require('../src/setup-team.cjs').confirmSetupTeam(control, ui, state, interactive) : undefined;
    setup.stage = 'SSH';
    const ssh = useAnywhereAccess ? await require('../src/ssh.cjs').setupSsh(control, ui) : undefined;
    setup.stage = 'BROWSER';
    const environment = installation.development ? 'dev' : installation.environment.name;
    const browser = clientOnly ? undefined
      : await require('../src/browser-setup.cjs').setupOptionalBrowser(control, ui, interactive, {environment});
    setup.stage = 'VERIFY';
    state = await require('../src/setup-readiness.cjs').verifySetup(setupControl, {
      name, connectionId: selected?.connectionId, anywhereAccess: useAnywhereAccess, enrolledClient,
      deferModelCheck: selected?.unavailable === true, allowUnavailableDiscovery: true, localOnly: !useAnywhereAccess,
    });
    if (pendingAccess) {
      require('../src/runtime-download.cjs').reportInstallIssue('ACCESS');
      state.setup = { ...state.setup, ...pendingAccess.setup };
      if (pendingAccess.requiresLocalApproval) state.requiresLocalApproval = true;
      if (values['anywhere-access'] || values['remote-control'] === 'on') process.exitCode = 1;
    }
    if (state.setup.modelStatus === 'deferred')
      ui.info('Model setup deferred. Run aglit models setup when you are ready to choose a model.');
    state = { ...state, ...(ssh ? {ssh} : {}), ...(registrationTeam ? {registrationTeam} : {}), browser, ...(useAnywhereAccess ?
      {employeeUrl: new URL(buildRemoteBrowserRoutePath('deviceHome', {deviceId: state.deviceId}), state.consoleUrl).href} : {}) };
    // Teach the coding agents on this computer (Claude Code, Codex) to drive Aglit. Never fails setup.
    let agentSkill;
    try { agentSkill = require('../src/agent-skills.cjs').installAgentSkill(); } catch (error) {
      process.stderr.write('Could not add the Aglit skill for coding agents: ' + error.message + '\n');
    }
    if (agentSkill?.agents.length) state = { ...state, agentSkill };
    ui.result(state);
    if (agentSkill?.agents.length) ui.info('Added the Aglit skill for ' + agentSkill.agents.join(' and ') + '. Restart the agent to load it.');
    if (state.setup.complete) await require('../src/browser-setup.cjs').showSetupNextSteps(control, ui, {
      interactive, connected: useAnywhereAccess, clientOnly, environment,
    });
    ui.finish(!requestedAnywhereAccess ? 'Client enrolled. Remote Control is off.' : useAnywhereAccess ? 'Remote Control connected' : 'Remote Control setup pending');
    return;
  }

  async function requestSetupPermissions() {
    setup.stage = 'PERMISSIONS';
    if (process.platform === 'darwin') {
      if (state.permissionStepsVersion !== 1) throw Error('Update the Aglit runtime before guided permission setup.');
      ui.permissions();
    }
    for (const [permission, key, label] of [
      ['screen-recording', 'screenRecording', 'Step 1 of 2: Allow screen capture'],
      ['accessibility', 'accessibility', 'Step 2 of 2: Allow screen control (keyboard and mouse)'],
    ]) {
      if (!interactive && process.platform === 'darwin') ui.info(label + ' is waiting for macOS approval.');
      const result = await ui.step(label, () => control('permissions', { permission }));
      if (!interactive) ui.result(result);
      if (result.permissions?.supported && result.permissions[key] !== 'granted')
        throw Error(label + ' was not approved. Rerun aglit init to continue.');
    }
  }

  if (command === 'account-reset') {
    const result = await control('account-reset');
    if (result?.reset !== true) throw Error('Account reset was not confirmed');
    ui.result(result); ui.finish('Account reset. Run aglit init to sign in again.'); return;
  }
  if (command === 'uninstall') {
    const unlock = await updates.prepareUninstall();
    try {
      const result = await control('uninstall');
      if (!result?.revoked || !result?.quitting || !Number.isSafeInteger(result.pid) || result.pid <= 0) throw Error('Revocation was not confirmed; installation preserved');
      ui.result(await ui.step('Remove this installation', () => finishUninstall(result)));
      ui.finish('Uninstalled'); return;
    } finally { unlock(); }
  }
  ui.result(await control(command));
  ui.finish('Done');
}

function run() {
  const setup = {};
  return Promise.resolve().then(() => {
    require('../src/windows-command-shims.cjs').repairWindowsCommandShims();
    return main(setup);
  }).catch(error => {
    // A capacity wait (75) already printed its waiting frame; adding a line after
    // it would hide the wait from Pipelines, which requires the frame to be last.
    if (!error.cancelled && error.exitCode !== 75) {
      if (setup.stage) require('../src/runtime-download.cjs').reportInstallIssue(setup.stage, error);
      else {
        // The native control socket is gone or refuses: Desktop is not running.
        const stopped = error.code === 'ECONNREFUSED' || error.code === 'ENOENT' &&
          (error.syscall === 'connect' || String(error.path || '').endsWith('sdk-ipc.json'));
        const message = withLauncher(stopped
          ? 'Aglit is installed but not running. Run aglit to start it. (' + error.code + ')' : String(error.message));
        process.stderr.write(`aglit: ${message}\n`);
      }
    }
    // 75 (EX_TEMPFAIL) is a capacity wait from a release recipe; Pipelines
    // treats it as waiting and retries. Every other failure stays 1.
    process.exitCode = error.cancelled ? 130 : error.exitCode === 75 ? 75 : 1;
  });
}
module.exports = {assertSetupRuntime, run};
if (require.main === module) run();
