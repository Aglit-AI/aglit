#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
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
    environment: {type:'string'}, file: {type:'string'}, to:{type:'string'}, run:{type:'string'}, source:{type:'string'}, 'request-id':{type:'string'},
    employee:{type:'string'}, task:{type:'string'}, message:{type:'string'}, 'source-session':{type:'string'},
    capacity:{type:'boolean'}, search:{type:'string'}, status:{type:'string'}, limit:{type:'string'}, cursor:{type:'string'},
    'anywhere-access':{type:'boolean'}, server:{type:'string'}, 'auth-provider':{type:'string'},
    'codes-file': { type: 'string' }, 'allow-ssh': { type: 'string' }, command: { type: 'string' }, 'two-factor': { type: 'string' }, connections: { type: 'string' }, attempt: { type: 'string' }, reauth: {type:'boolean'},
    harness: { type: 'boolean' }, 'accept-unsigned-windows': {type: 'boolean'}, 'migrate-existing-profile': {type:'boolean'}, application: {type: 'string'}, build: {type: 'string'},
    device: { type: 'string' }, fingerprint: { type: 'string' }, challenge: { type: 'string' }, code: { type: 'string' }, connection: { type: 'string' }, model: { type: 'string' }, name: { type: 'string' }, provider: { type: 'string' }, account: { type: 'string' },
    home: { type: 'string' }, repo: { type: 'string' }, branch: { type: 'string' }, team: { type: 'string' }, workspace: { type: 'string' }, check: { type: 'boolean' }, channel: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  }, allowPositionals: true, strict: true });
  return { ...result, nativeCodexArguments: native?.codex };
}
let parsedArguments;
try { parsedArguments = parseCommandLine(); require('../src/environment.cjs').configure(parsedArguments.values.environment); } catch { process.stderr.write('Invalid command or environment selection. Run aglit --help.\n'); process.exit(1); }
const installation = require('../src/installation.cjs');
const updates = require('../src/updates.cjs');
const { createUi } = require('../src/ui.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function assertSetupRuntime(state) {
  if (!Number.isSafeInteger(state.setupVersion) || state.setupVersion < 2)
    throw Error('This CLI requires a newer Aglit Computer Use runtime. Run aglit update, then rerun aglit init.');
}
const help = `Aglit Computer Use

  aglit [--environment production|dev|staging] COMMAND
                                Select a separate installation and account profile
  aglit                         Interactive setup
  aglit init                    Set up this computer
    [--name "Employee name"] [--provider codex|claude|auto]
    [--account EMAIL] [--anywhere-access] [--channel latest|embedded|staging]
  aglit install                 Install the verified Desktop runtime
    --accept-unsigned-windows   Accept company-published unsigned Windows releases
    --migrate-existing-profile Preserve a stopped standalone Dev/Staging profile
    --build RECEIPT            Install an original signed local macOS build
  aglit ui
  aglit devices list [--json]     List enrolled computers and their employee IDs
  aglit devices discover [--json] Discover local phones, simulators and emulators
  aglit devices attached [--json] List this employee's registered devices
  aglit devices register DEVICE_ID [--json]
  aglit devices attach DEVICE_ID [--json]
  aglit devices detach DEVICE_ID [--json]
  aglit devices interfaces [--json]
  aglit devices register --file JSON_FILE [--json]
  aglit ssh status|list
  aglit ssh DEVICE_ID [--command COMMAND]
  aglit capture-display         Write a JPEG from the running macOS desktop app to stdout
  aglit status [--json]
  aglit screen-control status|setup [--json]
                                Verify or grant the stable native Screen Control identity
  aglit account-server [--server HTTPS_ORIGIN] [--auth-provider PROVIDER_ID] [--json]
  aglit server init|validate|check|start|deploy [ENV] [--config FILE]
  aglit rename --name "Computer name"
  aglit console
  aglit web                     Open this environment with account and device verification
  aglit codex [CODEX_ARGUMENTS...] Run Codex with shared native memories
  aglit update [--check] [--channel latest|embedded|staging] [--json]
  aglit update --application /absolute/path/application.runtime.gz [--json]
  aglit update --build /absolute/path/to/built-package-receipt.json [--json]
  aglit updates status [--json]
  aglit enable | disable
  aglit access status|enable|disable [--json]
  aglit employees list [--capacity] [--json]
  aglit soul get [--employee EMPLOYEE_ID] [--json]
  aglit soul set --file UTF8_FILE [--employee EMPLOYEE_ID] [--json]
  aglit tasks list [--employee EMPLOYEE_ID] [--status STATUS] [--search TEXT]
    [--limit 1..100] [--cursor CURSOR] [--json]
  aglit tasks get TASK_ID [--employee EMPLOYEE_ID] [--json]
  aglit messages send --employee EMPLOYEE_ID --task TASK_ID
    (--message TEXT | --file UTF8_FILE) [--source-session SESSION_ID] [--json]
  aglit projects list [--team TEAM_ID] [--json]
  aglit projects init|register [DIRECTORY] [--name NAME] [--team TEAM_ID] [--json]
  aglit projects rename DIRECTORY --name NAME [--team TEAM_ID] [--json]
  aglit projects remove DIRECTORY [--team TEAM_ID] [--json]
                                Register a project and sync it across your devices
  aglit teams list
  aglit teams init --name "Team name" [--team TEAM_ID] [--workspace WORKSPACE_ID]
  aglit teams enroll --team TEAM_ID [--codes-file PRIVATE_JSON_FILE]
  aglit teams invite EMAIL --team TEAM_ID
  aglit pipelines list | devices
  aglit pipelines init [--repo GIT_URL] [--branch BRANCH]
  aglit pipelines promote PIPELINE_ID --to STAGE [--run RUN_ID] [--source COMMIT] [--request-id UUID] [--json]
                                Approve this candidate once; saved gates stay unchanged
  aglit browser setup|status [--json]
  aglit models import codex --home ABSOLUTE_CODEX_HOME --name NAME
  aglit models proxying on|off
  aglit models accounts
  aglit models list | setup | choose
  aglit models login copilot [--reauth] [--json]
  aglit models login-status copilot --attempt ATTEMPT_ID [--json]
  aglit models publish | unpublish --connection CONNECTION_ID --model MODEL_ID
  aglit models register --device DEVICE_ID --fingerprint SHA256 [--name NAME]
  aglit models prefer CONNECTION_ID|auto
  aglit models remove CONNECTION_ID
  aglit models pool POOL_ID --name NAME --connections local:ACCOUNT_A,local:ACCOUNT_B
  aglit models test --model MODEL_ID [--connection CONNECTION_ID] [--harness]
  aglit models unserve
  aglit uninstall

Aglit runs in the background. Use aglit ui to open the Desktop window.
Use --json with install, init, ui or status for non-interactive JSON output.
Uninstall revokes access and purges only this installation. Mini Computer,
VMs, shared browser profiles and original provider logins remain separate.
Local setup does not require an Aglit account. Anywhere Access and teams require sign-in.
`;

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

async function main() {
  if (parsedArguments.serverArguments) {
    if (installation.miniComputer) throw Error('Use the separate Aglit CLI to manage a server.');
    process.exitCode = await require('../src/server.cjs').runServer(
      parsedArguments.serverArguments, require('../src/environment.cjs').current().name);
    return;
  }
  const delegated = installation.development || parsedArguments.values.build ? null : updates.delegate(__filename); if (delegated !== null) { process.exitCode = delegated; return; }
  const { values, positionals } = parsedArguments;
  const interactive = Boolean(process.stdin.isTTY && process.stderr.isTTY && !values.json && !process.env.CI);
  if (values.help || !positionals.length && !interactive) { process.stdout.write(help); return; }
  const [command = 'init', email, connectionId] = require('../src/command-groups.cjs').commandGroups(positionals);
  if (installation.miniComputer && !['install','status','update','updates'].includes(command))
    throw Error('Use the native mini computer entry; its enrollment and setup remain owned by the Host');
  const options = {
    ...require('../src/management.cjs').options,
    'devices-discover': ['json'], 'devices-attached': ['json'], 'devices-interfaces': ['json'],
    'devices-attach': ['json'], 'devices-detach': ['json'], 'devices-register': ['file','json'],
    codex: [],
    'capture-display': [],
    'screen-control': ['json'],
    'account-server':['server','auth-provider','json'],
    'projects-list': ['team','json'], 'projects-register': ['team','name','json'], 'projects-rename': ['team','name','json'], 'projects-remove': ['team','json'],
    models: ['home','device','fingerprint','name','json','challenge','code','connection','connections','model','harness','attempt','reauth'],
    install: ['json', 'channel', 'accept-unsigned-windows', 'migrate-existing-profile', 'build'], init: ['name', 'provider', 'account', 'json', 'channel', 'accept-unsigned-windows', 'allow-ssh', 'anywhere-access'],
    ssh: ['command', 'json'], 'devices-list': ['json'], ui: ['json', 'channel'], status: ['json'], update: ['check', 'channel', 'json', 'application', 'build'], updates: ['json'], enable: ['two-factor','json'], disable: ['json'], rename: ['name', 'json'], console: ['json'], web: ['json'], teams: ['json'], 'team-enroll': ['team','codes-file','json'], team: ['name', 'team', 'workspace', 'json'], pipelines: ['json'], 'pipelines-list': ['json'], 'pipelines-init': ['repo','branch','json'], 'models-accounts': ['json'], browser: ['json'], invite: ['team'], uninstall: [],
  };
  if (!Object.hasOwn(options, command) || Object.keys(values).some(key => key !== 'environment' && !options[command].includes(key)) || require('../src/command-groups.cjs').commandGroups(positionals).length > (command === 'models' ? 3 : ['pipelines-promote','tasks-get', 'invite', 'updates', 'browser', 'ssh', 'screen-control', 'projects-register', 'projects-rename', 'projects-remove', 'devices-attach', 'devices-detach'].includes(command) ? 2 : 1)) throw Error('Invalid command or options. Run aglit --help.');
  const management = Object.hasOwn(require('../src/management.cjs').options,command);
  if (management) require('../src/management.cjs').validate(command,email,values);
  if (values['allow-ssh'] !== undefined) throw Error('SSH follows Anywhere Access. Remove --allow-ssh and change Anywhere Access in local user settings.');
  if (command === 'ssh' && ['on','off'].includes(email)) throw Error('SSH follows Anywhere Access. Change Anywhere Access in local user settings.');
  if (command === 'ssh' && (!email || (['on','off','status','list'].includes(email) ? values.fingerprint || values.command : !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(email) || values.json))) throw Error('Use aglit ssh status|list or aglit ssh DEVICE_ID [--command COMMAND].');
  if (values['two-factor'] !== undefined && values['two-factor'] !== 'on')
    throw Error('Security codes are required and cannot be disabled.');
  if (installation.development && !management && !['devices-discover','devices-attached','devices-interfaces','devices-attach','devices-detach','devices-register','capture-display','screen-control','codex','projects-list','projects-register','projects-rename','projects-remove','account-server','ssh','devices-list','models','status','init','models-accounts','enable','disable','ui','browser','teams','team','team-enroll','invite','console','web','pipelines','pipelines-list','pipelines-init'].includes(command)) throw Error('Source profile supports model/setup, teams, access and window commands; installed runtime management is separate');
  if (command === 'projects-rename' && !values.name) throw Error('Provide --name for the project');
  if (command === 'screen-control' && !['status','setup'].includes(email)) throw Error('Use aglit screen-control status|setup [--json].');
  if (command === 'browser' && !['setup','status'].includes(email)) throw Error('Use aglit browser setup|status');
  if (command === 'updates' && email !== 'status') throw Error('Use aglit updates status');
  if (values.channel !== undefined && !['latest', 'embedded', 'staging'].includes(values.channel)) throw Error('Update channel must be latest, embedded or staging');
  if (values.team && !/^[A-Za-z0-9._:-]{1,128}$/.test(values.team)) throw Error('Invalid team ID');
  if (values.provider && !/^[a-z0-9._-]{1,64}$/.test(values.provider)) throw Error('Invalid provider');
  if (command === 'models') require('../src/model-connections.cjs').validateModelCommand(email,connectionId,values);
  const validEmail = value => value.length <= 254 && /^[^\s@*]+@[^\s@*]+\.[^\s@*]+$/.test(value);
  const recipient = command === 'invite' ? email : undefined;
  if (recipient && !validEmail(recipient)) throw Error('An individual invitation email address is required');
  if (values.account !== undefined && !validEmail(values.account)) throw Error('An individual account email address is required');
  if (command === 'invite' && (!recipient || !values.team)) throw Error('Invitations require an email address and --team TEAM_ID');
  if (values.name !== undefined && (!values.name.trim() || values.name.length > 100 || /[\x00-\x1f\x7f-\x9f]/.test(values.name))) throw Error((command.startsWith('projects-') ? 'Project' : 'Computer') + ' name must contain 1–100 printable characters');
  if (command === 'codex') { await require('../src/native-codex.cjs').runCodex(installation, parsedArguments.nativeCodexArguments ?? []); return; }
  const ui = await createUi(interactive && !management && !(command === 'ssh' && !['on','off','status','list'].includes(email)));
  const installed = () => fs.existsSync(path.join(installation.root, 'installation.json'));
  if (command === 'update') {
    if (values.application !== undefined) {
      if (values.check || values.channel !== undefined || values.build !== undefined) throw Error('--application requires an explicit archive and cannot be combined with --check, --channel or --build');
      if (!installed()) throw Error('Install the enrolled Mac Desktop release before applying an application update');
      ui.result(await ui.step('Apply signed application update', () => require('../src/application-updates.cjs').applyApplication(values.application)));
      ui.finish('Application update complete'); return;
    }
    if (values.build && (values.check || values.channel)) throw Error('--build cannot be combined with --check or --channel');
    ui.result(await ui.step(values.build ? 'Activate signed local build' : values.check ? 'Check npm updates' : 'Update Aglit from npm', () => values.build ? updates.updateFromBuild(values.build) : updates.update({check: Boolean(values.check), channel: values.channel})));
    ui.finish('Update check complete'); return;
  }
  if (command === 'updates') {
    if (!installed()) throw Error('Run aglit init before checking update status');
    ui.result(await updates.status());
    ui.finish('Automatic updates'); return;
  }
  if (command === 'install') {
    const receipt = await ui.step('Download and verify Desktop', () => installation.install(values.channel, values['accept-unsigned-windows'] === true, interactive ? ui.unsignedWindows : undefined, values['migrate-existing-profile'] === true, values.build));
    if (installation.environment.name === 'staging') await require('../src/staging-host-recovery.cjs').recoverStagingHost();
    updates.initialize(values.channel);
    if (interactive) ui.info('Desktop installed. Run aglit init to set up this computer.');
    else ui.result(receipt);
    ui.finish('Ready for setup'); return;
  }
  if (command === 'status' && !installed()) {
    ui.result({ product: 'Aglit Computer Use', environment: installation.environment.name, installed: false, running: false, enabled: false });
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
  const mode = ['init','ui'].includes(command) ? 'headed' : 'headless';
  if (command === 'init') {
    if (!installed()) {
      if (!interactive && !name) throw Error('Provide --name for unattended setup');
      await ui.step('Download and verify Desktop', () => installation.install(values.channel, values['accept-unsigned-windows'] === true, interactive ? ui.unsignedWindows : undefined));
    }
  }
  if (!installed()) throw Error('Run aglit init to install and register this computer first.');
  installation.readInstallation();
  if (!installation.development && ['ui', 'init'].includes(command)) {
    const recovered = await updates.recoverActivation();
    if (recovered.updating) { ui.result(recovered); ui.finish('Update in progress'); return; }
  }
  if (!installation.development && ['ui', 'init'].includes(command)) updates.initialize(values.channel);
  const configPath = path.join(installation.profile, 'ipc/sdk-ipc.json');
  const control = (action, fields = {}) => require('../src/control.cjs').control(configPath, action, fields);
  if (management) {
    const result = await require('../src/management.cjs').managementCommand(configPath,control,command,email,values);
    if (command === 'soul-get' && !values.json) process.stdout.write(result.systemPrompt);
    else if (values.json) ui.result(result);
    else process.stdout.write(require('../src/management.cjs').format(command,result));
    if (command === 'messages-send' && !result.queued) process.exitCode = 1;
    if (command === 'tasks-get' && !result.task && result.tasks?.length !== 1) process.exitCode = 1;
    return;
  }
  if (command === 'screen-control') {
    const result = await require('../src/screen-control.cjs').screenControlCommand(control, email, {environment: installation.development ? 'dev' : installation.environment.name});
    ui.result(result);
    ui.finish(result.ready ? 'Screen Control ready' : result.supported ? 'Screen Control setup required' : 'Screen Control platform status');
    if (result.supported && !result.ready) process.exitCode = 1;
    return;
  }
  if (command === 'capture-display') {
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
    if (command === 'status') { ui.result({ product: 'Aglit Computer Use', installed: true, running: false, enabled: null, error: error.message }); ui.finish('Runtime stopped'); process.exitCode = 1; return; }
    state = await ui.step('Start Desktop in the background', async () => {
      // A stopped legacy runtime can make its first npm migration here without
      // terminating active work or relying on handoff commands it predates.
      if (updates.state().automatic && updates.runtimeStopped(installation.readInstallation())) {
        try { await updates.update(); } catch {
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
  if (!installation.development && state.running && ['status', 'ui', 'init'].includes(command)) updates.rememberStatus(state);
  if (!installation.development && state.running) {
    if (['ui', 'init'].includes(command)) updates.ensureWorker(state.pid);
    else {
      try { updates.ensureWorker(state.pid); } catch { /* An updater restart must not block the command. */ }
    }
  }
  const modelQuestion = interactive ? async text => {
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    try { return await prompt.question(text); } finally { prompt.close(); }
  } : undefined;
  if (command === 'ssh') {
    const result = await require('../src/ssh.cjs').sshCommand(control,email,values,modelQuestion);
    if (['on','off','status','list'].includes(email)) { ui.result(result); ui.finish('SSH settings'); }
    return;
  }
  if (command === 'projects-list' || command === 'projects-register' || command === 'projects-rename' || command === 'projects-remove') {
    const result = await control(command, {...(values.team ? {teamId:values.team} : {}),
      ...(command !== 'projects-list' ? {path:path.resolve(email)} : {}),...(values.name?{name:values.name}:{})});
    ui.result(result); ui.finish(command === 'projects-register' ? 'Project initialized with sync enabled' : command === 'projects-rename' ? 'Project renamed across devices' : command === 'projects-remove' ? 'Project removed; local files retained' : 'Registered projects'); return;
  }
  if (command === 'models') {
    ui.result(await require('../src/model-connections.cjs').modelCommand(control,email,connectionId,values,modelQuestion,interactive ? ui.modelConnection : undefined));
    ui.finish('Model connections'); return;
  }
  if (command === 'models-accounts') { const view=await require('../src/model-connections.cjs').listModelConnections(control);ui.result({accounts:view.connections.filter(value=>value.kind==='local'&&!value.id.startsWith('local:pool:')),warnings:view.warnings||[]});ui.finish('Model accounts');return; }
  if (command === 'status') { ui.result(state); ui.finish('Computer status'); return; }
  if (command === 'browser') {
    ui.result(email === 'status' ? await control('browser-status') : await require('../src/browser-setup.cjs').setupBrowser(control, ui, interactive));
    ui.finish('Browser extension'); return;
  }
  if (['devices-discover','devices-attached','devices-interfaces','devices-attach','devices-detach','devices-register'].includes(command)) {
    ui.result(await require('../src/devices.cjs').deviceCommand(control,command,email,values));
    ui.finish('Employee devices'); return;
  }
  if (command === 'devices-list') {
    ui.result(await control('devices-list'));
    ui.finish('Enrolled computers');
    return;
  }
  if (command === 'web') { ui.result(await control('open-web', { environment: installation.development ? 'dev' : installation.environment.name })); ui.finish('Opened authenticated Aglit web'); return; }
  if (command === 'console') { ui.result({ url: state.consoleUrl }); ui.finish('Console'); return; }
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
    ui.result(result); ui.finish(result.complete ? 'Team computers connected' : 'Approve sign-in on the selected computer and enter its code.'); return;
  }
  if (command === 'team') {
    if (!values.name) throw Error('Provide --name for the team');
    ui.result(await ui.step('Set up your team', () => control('setup-team', {
      name: values.name, ...(values.team ? { teamId: values.team } : {}),
      ...(values.workspace ? { workspaceId: values.workspace } : {}),
    })));
    ui.finish('Manage your team in Console settings: https://console.aglit.ai/?settings=teams'); return;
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
    ui.result(result);ui.finish(values['auth-provider']?'Complete company sign-in in your browser':'Account server');return;
  }
  if (command === 'init') {
    assertSetupRuntime(state);
    state = await require('../src/setup-account.cjs').setupAccount(control, ui, state, { interactive, expectedEmail: values.account });
    const teamSelection = await require('../src/setup-team.cjs').chooseSetupTeam(control, ui, state, interactive);
    if (!values.name && interactive) name = await ui.name(state.name || os.hostname());
    name ||= state.name;
    if (!name) throw Error('Provide --name for unattended setup');
    // The remote catalog alone allows 10 seconds. Leave room for the native
    // handshake and local accounts before deferring model setup.
    const setupControl = (action, fields) => action === 'models-list'
      ? ui.step('Look for connected model accounts', () => require('../src/control.cjs').control(configPath, action, fields, undefined, 15_000))
      : control(action, fields);
    const selected = await require('../src/model-connections.cjs').chooseModelConnection(setupControl, { provider: values.provider, question: modelQuestion, allowDeferred: true, ...(interactive ? { selectChoice: ui.modelConnection } : {}) });
    for (const warning of selected?.view.warnings || []) ui.info(warning);
    await ui.step('Save computer settings', () => control('configure', { name,
      ...(selected?.connectionId ? { model_connection_id: selected.connectionId,
        ...(selected.modelId ? {model_id:selected.modelId,provider:selected.provider} : {}) } : !selected.unavailable && values.provider && values.provider !== 'auto' ? { provider: values.provider } : {}) }));
    if (process.platform === 'darwin') {
      ui.permissions();
    }
    if (process.platform === 'darwin' && state.permissionStepsVersion !== 1)
      throw Error('Update the Aglit runtime before guided permission setup. No permission request was sent.');
    for (const [permission, key, label] of [
      ['screen-recording', 'screenRecording', 'Step 1 of 2: Allow screen capture'],
      ['accessibility', 'accessibility', 'Step 2 of 2: Allow screen control (keyboard and mouse)'],
    ]) {
      if (!interactive) ui.info(label + ': waiting for macOS approval.');
      const result = await ui.step(label, () => control('permissions', { permission }));
      if (!interactive) ui.result(result);
      if (result.permissions?.supported && result.permissions[key] !== 'granted')
        throw Error(label + ' was not approved. Setup has not advanced. Rerun aglit init to continue.');
    }
    state = await control('status');
    if (values['anywhere-access'] && !state.email) throw Error('Sign in to Aglit before enabling Anywhere Access. Rerun aglit init --account EMAIL --anywhere-access.');
    const useAnywhereAccess = Boolean(state.email) &&
      (values['anywhere-access'] === true || state.enabled === true || interactive && await ui.anywhereAccess());
    if (useAnywhereAccess) {
      state = await require('../src/setup-readiness.cjs').completeAnywhereAccess(control, ui, state, {interactive});
      if (state.setup?.complete === false) {
        ui.result(state); process.exitCode = 1;
        ui.finish('Setup needs local OS approval. Rerun aglit init to resume.');
        return;
      }
    }
    if (!installation.development) updates.rememberStatus(state);
    if (useAnywhereAccess && (typeof state.deviceId !== 'string' || !state.deviceId)) throw Error('Registration returned no device ID. Check aglit status before retrying.');
    let registrationTeam;
    if (useAnywhereAccess && teamSelection) {
      if (teamSelection.accountEmail !== state.email || teamSelection.deviceId && teamSelection.deviceId !== state.deviceId)
        throw Error('The setup account or computer changed. Rerun aglit init to choose its team.');
      const { teamId, sourceTeamId, accountEmail } = teamSelection;
      registrationTeam = await ui.step('Verify computer team registration', () => control('register-team', {
        teamId, deviceId: state.deviceId, accountEmail, ...(sourceTeamId ? { sourceTeamId } : {}),
      }));
    } else if (teamSelection && teamSelection.teamId !== 'personal' && !teamSelection.teamId.startsWith('personal:')) {
      ui.info('Enable Anywhere Access to register this computer with the selected team.');
    }
    const ssh = useAnywhereAccess ? await require('../src/ssh.cjs').setupSsh(control, ui) : undefined;
    const browser = await require('../src/browser-setup.cjs').setupOptionalBrowser(control, ui, interactive);
    await control('window', { mode });
    state = await require('../src/setup-readiness.cjs').verifySetup(setupControl, {
      name, connectionId: selected.connectionId, anywhereAccess: useAnywhereAccess,
      deferModelCheck: selected.unavailable === true, allowUnavailableDiscovery: true,
    });
    if (state.setup.modelStatus === 'deferred')
      ui.info('Model setup deferred. Run aglit models setup when you are ready to choose a model.');
    state = { ...state, ...(ssh ? {ssh} : {}), ...(registrationTeam ? {registrationTeam} : {}), browser, ...(useAnywhereAccess ?
      {employeeUrl: new URL(`/devices/${encodeURIComponent(state.deviceId)}`, state.consoleUrl).href} : {}) };
    ui.result(state); ui.finish(useAnywhereAccess ? 'Anywhere Access enabled' : 'Ready for local use'); return;
  }
  if (command === 'invite') { const result = await control('invite', { teamId: values.team, email }); ui.result(result); ui.finish(result?.invitationWarning || 'Invitation sent'); return; }
  if (command === 'uninstall') {
    const unlock = await updates.prepareUninstall();
    try {
      const result = await control('uninstall');
      if (!result?.revoked || !result?.quitting || !Number.isSafeInteger(result.pid) || result.pid <= 0) throw Error('Revocation was not confirmed; installation preserved');
      ui.result(await ui.step('Remove this installation', () => finishUninstall(result)));
      ui.finish('Uninstalled'); return;
    } finally { unlock(); }
  }
  try {
    ui.result(await control(command, command === 'enable' && values['two-factor'] !== undefined
      ? { requireTwoFactor: String(values['two-factor'] === 'on') } : {}));
  } catch (error) {
    if (command === 'enable' && values['two-factor'] !== undefined && /Unknown Computer Use command or field/.test(error.message))
      throw Error('This Desktop runtime needs an update to change two-factor settings. Run aglit update, then retry.');
    throw error;
  }
  ui.finish('Done');
}

function run() { return main().catch(error => {
  if (!error.cancelled) process.stderr.write(`aglit: ${error.message}\n`);
  process.exitCode = error.cancelled ? 130 : 1;
}); }
module.exports = {assertSetupRuntime, run};
if (require.main === module) run();
