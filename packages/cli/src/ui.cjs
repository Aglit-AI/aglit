'use strict';

const fs = require('node:fs');
const path = require('node:path');

function documentationHelp(section, { optional = false } = {}) {
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  let markdown = readme;
  if (section) {
    const headings = Array.from(readme.matchAll(/^(#{2,3}) (.+)$/gm));
    const match = headings.find(heading => heading[2].toLowerCase() === section.toLowerCase());
    if (match) {
      const next = headings.find(heading => heading.index > match.index && heading[1].length <= match[1].length);
      markdown = readme.slice(match.index, next?.index);
    } else if (!optional) throw Error('CLI help section is missing: ' + section);
  }
  let inCode = false;
  const lines = [];
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) {
      inCode = !inCode;
    } else if (inCode) {
      lines.push('  ' + line);
    } else {
      lines.push(line.replace(/^#{1,3} /, '')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)'));
    }
  }
  return lines.join('\n').trimEnd() + '\n';
}

const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, '');
function teamsFromRoles(value) {
  return (value?.teams || []).map(team => {
    const accepted = (team.members || []).filter(member => member.status === 'accepted');
    return {
      id: team.teamId, name: team.teamName, roles: [team.canManage ? 'Administrator' : 'Member'],
      owner: accepted.find(member => member.isOwner)?.email,
      admins: accepted.filter(member => member.role === 'team_admin').map(member => member.email),
      computers: (team.agents || []).map(agent => agent.name?.trim() || agent.deviceId),
    };
  });
}
function browserStatus(value) {
  if (value.connected === true) return 'connected';
  const warning = value.connected === false ? 'Warning: Chrome extension disconnected' : 'Warning: Chrome extension status unknown';
  return warning + ' (' + browserDetail(value) + '). ' + (value.hint || 'Open the Aglit AI extension in the original Chrome profile.');
}

function browserDetail(value) {
  if (value.permissionRequired === 'chrome-profile-access' || value.detectionAvailable === false || typeof value.installed !== 'boolean')
    return 'installation not confirmed';
  if (!value.installed) return 'not installed';
  if (!value.enabled) return 'installed, disabled';
  return value.connected === false ? 'enabled, native connection unavailable' : 'enabled, connection not checked';
}

function browserInstructions(value) {
  if (value.storeUrl) return 'Open ' + clean(value.storeUrl) + ' in Chrome and choose Add to Chrome.';
  return 'Open chrome://extensions in Chrome, turn on Developer mode, and choose Load unpacked.\nSelect ' + clean(value.extensionPath) + '.';
}

async function createUi(interactive, prompts) {
  if (!interactive) return {
    interactive: false,
    step: (_label, action) => action(),
    result: value => process.stdout.write(JSON.stringify(value, null, 2) + '\n'),
    info: message => process.stderr.write(message + '\n'),
    selection: (label, value) => process.stderr.write(label + ': ' + clean(value) + '\n'),
    permissions: () => process.stderr.write('In System Settings → Privacy & Security, enable the app or helper shown in each requested Screen Recording and Accessibility pane. Current helpers may appear as Open Computer Use or Aglit Screen Capture Helper; the desktop app may appear as Aglit Computer Use (with its environment suffix). Keep each pane open until its permission is granted. Previously denied permissions must be enabled there manually.\n'),
    browserExtension: value => process.stderr.write(browserInstructions(value) + '\n'),
    finish() {},
  };
  const p = prompts ?? await import('@clack/prompts');
  let activeSpinner, openPrompts = 0;
  p.intro('Aglit Computer Use');
  async function answer(promise) {
    openPrompts++;
    const value = await promise.finally(() => { openPrompts--; });
    if (p.isCancel(value)) {
      p.cancel('Setup cancelled.');
      throw Object.assign(Error('Setup cancelled'), { cancelled: true });
    }
    return value;
  }
  return {
    interactive: true,
    name: initialValue => answer(p.text({ message: 'Name this computer (press Enter to keep the suggested name)', placeholder: initialValue, defaultValue: initialValue,
      validate: value => value && (!value.trim() || value.length > 100 || /[\x00-\x1f\x7f-\x9f]/.test(value)) ? 'Use 1–100 printable characters.' : undefined })),
    provider: (providers, preferred) => answer(p.select({ message: 'Choose your AI provider', initialValue: preferred,
      options: providers.map(value => ({ value, label: value === 'codex' ? 'Codex' : 'Claude' })) })),
    selection: (label, value) => p.log.step(clean(label) + '\n' + clean(value)),
    permissions: () => p.note('In System Settings → Privacy & Security, enable the app or helper shown in each requested pane:\n1. Screen Recording (Screen & System Audio Recording on newer macOS)\n2. Accessibility\n\nCurrent helpers may appear as Open Computer Use or Aglit Screen Capture Helper.\nThe desktop app may appear as Aglit Computer Use (with its environment suffix).\nSetup waits for each grant before opening the next pane.\nPreviously denied permissions must be enabled there manually.\nIf macOS asks you to quit and reopen the named app, do so and rerun this CLI’s init command.', 'Allow screen sharing and input'),
    browserExtension: value => p.note(browserInstructions(value) +
      '\nIf already installed but disabled, enable Aglit AI in chrome://extensions.\nSetup checks the native connection after installation.', 'Set up Aglit AI in Chrome'),
    teams(value) {
      const teams = teamsFromRoles(value);
      p.note(teams.length ? teams.map(team => {
        const name = clean(team.name) || clean(team.id);
        const id = name === clean(team.id) ? '' : ` (${clean(team.id)})`;
        const contact = team.owner ? 'Owner: ' + clean(team.owner) :
          team.admins.length ? 'Admin: ' + team.admins.map(clean).join(', ') : '';
        const computers = team.computers.length ? 'Computers: ' + team.computers.map(clean).join(', ') : 'No computers listed';
        return [`${name}${id}  ${team.roles.map(clean).join(', ')}`, contact, computers].filter(Boolean).join('\n  ');
      }).join('\n') : 'No team memberships.', 'Your teams');
      return teams;
    },
    pipelines(value) {
      p.note((value.devices.length ? value.devices.map(device => `${clean(device.name)}${device.platform ? ' · ' + clean(device.platform) : ''}`).join('\n') + '\n\n' : 'No authorized pipeline devices.\n\n'), 'Pipeline devices');
    },
    setupTarget: (options, includeHost) => answer(p.select({
      message: includeHost ? 'What do you want to set up?' : 'Choose a guest operating system',
      options: [
        ...(includeHost ? [{ value: 'host', label: 'This computer' }] : []),
        ...options,
      ],
    })),
    setupMode: ({origin}) => answer(p.select({
      message: 'How do you want to use Aglit?',
      initialValue: 'login',
      options: [
        {value:'login', label:'Sign in to Aglit', hint:'Use your phone or team with ' + clean(origin)},
        {value:'custom', label:'Use a company server', hint:'Choose this if your team gave you a server address.'},
      ],
    })),
    accountServer: ({origin, custom}) => answer(p.select({
      message: 'Account server',
      initialValue: 'keep',
      options: [
        {value:'keep', label:clean(origin), hint:custom ? 'Current company server' : 'Default for this CLI environment'},
        ...(custom ? [{value:'default', label:'Use the default server for this CLI environment'}] : []),
        {value:'custom', label:'Use a different server'},
      ],
    })),
    accountServerOrigin: () => answer(p.text({
      message: 'Company account server',
      placeholder: 'https://aglit.example.com',
      validate: value => !value?.trim() || value.length > 2048 ? 'Enter the company server HTTPS origin.' : undefined,
    })),
    termsNotice: () => p.log.info('By continuing, you agree to the Terms of Service (https://aglit.ai/terms/) and acknowledge the Privacy Policy (https://aglit.ai/privacy/), including product usage analytics. You must be 13 or older.'),
    confirmAccountServerChange: () => answer(p.confirm({
      message: 'Change servers? This signs out and removes this computer’s current Anywhere Access registration.',
      initialValue: false,
    })),
    aglitProvider: () => answer(p.select({
      message: 'Sign in with',
      options: [{value:'google',label:'Google'},{value:'apple',label:'Apple'},{value:'microsoft',label:'Microsoft'},
        {value:'email',label:'Email',hint:'Get a one-time code'}],
    })),
    signInEmail: () => answer(p.text({
      message: 'Email address',
      validate: value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value?.trim() ?? '') ? undefined : 'Enter an email address.',
    })).then(value => value.trim()),
    signInCode: email => answer(p.password({
      message: `Enter the 6-digit code sent to ${clean(email)}`,
      validate: value => /^\d{6}$/.test(value?.trim() ?? '') ? undefined : 'Enter the 6-digit code.',
    })).then(value => value.trim()),
    projectAccessCode: () => answer(p.password({
      message: 'Enter the Anywhere Access security code from the project’s source computer',
      validate: value => /^[0-9]{4,12}$/.test(value?.trim() ?? '') ? undefined : 'Enter the security code shown on the source.',
    })).then(value => value.trim()),
    accountProvider: providers => answer(p.select({
      message: 'Company sign-in provider',
      options: providers.map(provider => ({value:provider.id, label:clean(provider.displayName)})),
    })),
    account: email => answer(p.select({ message: 'Aglit account', initialValue: 'keep',
      options: [{value:'keep',label:clean(email)},
        {value:'refresh',label:'Sign in again as '+clean(email),hint:'Keeps this computer’s pairings'},
        {value:'change',label:'Use a different account',hint:'Signs out; other computers ask for their code again'}] })),
    async enrollmentCode(computers) {
      activeSpinner?.stop('Requested Anywhere Access verification');
      try {
        const computer = await answer(p.select({
          message: 'Verify Anywhere Access or continue with on-device models',
          options: [
            ...computers.map(computer => ({ value: computer, label: clean(computer.name), hint: clean(computer.deviceId) })),
            { value: null, label: 'Use on-device models for now' },
          ],
        }));
        if (!computer) return undefined;
        const code = await answer(p.password({
          message: `Approve sign-in on ${clean(computer.name)}, then enter its six-digit security code`,
          validate: value => /^\d{6}$/.test(value.trim()) ? undefined : 'Enter a six-digit security code.',
        }));
        return { deviceId: computer.deviceId, code: code.trim() };
      } finally { activeSpinner?.start('Verify Anywhere Access connection'); }
    },
    anywhereAccess: () => answer(p.confirm({message:'Enable Anywhere Access so you can control this computer from another device?',initialValue:true,active:'Yes',inactive:'Not now'})),
    async unsignedWindows({version}) {
      activeSpinner?.stop('Desktop release selected');
      try {
        return await answer(p.confirm({message:'Install unsigned Aglit Desktop '+clean(version)+'? Windows security settings still apply.',initialValue:false}));
      } finally { activeSpinner?.start('Verify and install Desktop'); }
    },
    async modelConnection(connections, preferred, allowDeferred = false, discoveryPending = false) {
      const accounts = connections;
      const providers = [...new Set(accounts.flatMap(value => value.models.map(model => model.provider)))];
      const isOpenAI = provider => provider === 'codex' || provider === 'openai';
      providers.sort((a, b) => Number(isOpenAI(b)) - Number(isOpenAI(a)));
      const labels = { codex: 'OpenAI (ChatGPT / Codex)', openai: 'OpenAI', claude: 'Anthropic (Claude)', gemini: 'Google (Gemini)', grok: 'xAI (Grok)', copilot: 'GitHub Copilot' };
      const provider = await answer(p.select({ message: 'Choose your AI provider', options: [
        ...providers.map(value => ({ value, label: labels[value] || clean(value) })),
        ...(discoveryPending ? [{value:'__show_all_accounts__',label:'Show accounts on other computers'}] : []),
        {value:'__refresh_accounts__',label:'Refresh available accounts'},
        {value:'__add_account__',label:'Add an account or API key…'},
        ...(allowDeferred ? [{ value: '__defer_model__', label: 'Choose a model later' }] : []),
      ] }));
      if (provider === '__show_all_accounts__') return {showAll:true};
      if (provider === '__refresh_accounts__') return {refresh:true};
      if (provider === '__add_account__') return {addLocal:true};
      if (provider === '__defer_model__') return {deferred:true};
      const eligible = accounts.filter(value => value.models.some(model => model.provider === provider));
      const isAccountPool = value => (value.source_connection_id ?? value.id).startsWith('local:team-pool:');
      const defaultPool = eligible.find(value => value.kind === 'local' && isAccountPool(value)) ?? eligible.find(isAccountPool);
      const ordered = defaultPool ? [defaultPool, ...eligible.filter(value => value !== defaultPool)] : eligible;
      const connectionId = eligible.length === 1 ? eligible[0].id : await answer(p.select({
        message: 'Choose your account or API key',
        initialValue: defaultPool?.id ?? (eligible.some(value => value.id === preferred) ? preferred : eligible[0].id),
        options: ordered.map(value => {
          let label = clean(value.name);
          if (value === defaultPool) label = 'Model Account Pool (Randomly select across all your accounts)';
          else if (isAccountPool(value)) label = 'Model Account Pool · ' + label;
          return { value: value.id, label };
        }),
      }));
      const connection = eligible.find(value => value.id === connectionId);
      const models = connection.models.filter(model => model.provider === provider);
      const modelId = await answer(p.select({ message: 'Choose your model', options: models.map(model => ({ value: model.id, label: clean(model.name || model.id), hint: model.name && model.name !== model.id ? clean(model.id) : undefined })) }));
      return { connectionId, provider, modelId };
    },
    async step(label, action) {
      if (process.platform === 'win32') {
        // Repeated spinner redraws can flicker in Windows consoles. Append lines
        // instead, and mark the step complete only once its work has finished.
        const started = Date.now(), seconds = () => Math.round((Date.now() - started) / 1000);
        p.log.info(label + '…');
        const waiting = setInterval(() => { if (!openPrompts) p.log.message(`Still working (${seconds()} s). Keep this window open.`); }, 20_000);
        waiting.unref();
        try { const value = await action(); p.log.success(label); return value; }
        catch (error) { p.log.warn('Setup paused'); throw error; }
        finally { clearInterval(waiting); }
      }
      const spinner = p.spinner(), previous = activeSpinner; activeSpinner = spinner; spinner.start(label);
      try { const value = await action(); spinner.stop(label); return value; }
      catch (error) { spinner.stop('Setup paused'); throw error; }
      finally { activeSpinner = previous; }
    },
    result(value) {
      if (value.transport) {
        const { api, media, error } = value.transport;
        const lines = [
          api && ('Endpoint ' + clean(api.origin)),
          api && ('Gateway  ' + (api.route || 'unknown') + ' (' + api.status + ')'),
          media?.status === 'observed' && ('Desktop  ' + media.direct + ' direct, ' + media.turn + ' TURN, ' +
            media.negotiating + ' negotiating, ' + media.unknown + ' unknown'),
          media?.status === 'unavailable' && 'Desktop  No active host observation',
          value.browser && `Browser   ${browserStatus(value.browser)}`,
          error && clean(error),
        ];
        p.note(lines.filter(Boolean).join('\n'), 'Remote transport');
        return;
      }
      if (value.product === 'Aglit Computer Use' || value.product === 'Aglit Mini Computer') {
        p.note([
          value.name && `Computer  ${clean(value.name)}`,
          value.email && `Account   ${clean(value.email)}`,
          value.registrationTeam && `Registered team  ${clean(value.registrationTeam.teamName)}`,
          `Runtime   ${value.running ? 'running' : value.installed ? 'stopped' : 'not installed'}`,
          value.mode && `Window    ${value.windowVisible ? 'open' : 'hidden'}`,
          `Access    ${value.connected ? 'connected' : value.enabled ? 'connecting' : 'disabled'}`,
          value.browser && `Browser   ${browserStatus(value.browser)}`,
          value.provider && `Provider  ${clean(value.provider)}`,
        ].filter(Boolean).join('\n'), 'This computer');
      } else if (Object.hasOwn(value, 'extensionId') && typeof value.installed === 'boolean') {
        p.note('Aglit AI extension: ' + browserStatus(value), 'Browser extension');
      } else p.log.info(JSON.stringify(value, null, 2));
    },
    info: message => p.log.info(clean(message)),
    finish: message => p.outro(message),
  };
}

module.exports = { createUi, teamsFromRoles, documentationHelp };
