'use strict';

const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, '');
function teamsFromRoles(value) {
  const teams = new Map();
  for (const company of value?.companies || []) {
    for (const team of [...(company.teams || []), ...(company.organizations || []).flatMap(organization => organization.teams || [])]) {
      if (typeof team.teamId === 'string') teams.set(team.teamId, { id: team.teamId, roles: team.roles || [] });
    }
  }
  for (const role of value?.roles || []) {
    const id = role.teamId || (role.scopeType === 'team' ? role.scopeId : null);
    if (typeof id === 'string' && !teams.has(id)) teams.set(id, { id, roles: [role.roleLabel || role.role].filter(Boolean) });
  }
  return [...teams.values()];
}
async function createUi(interactive) {
  if (!interactive) return {
    interactive: false,
    step: (_label, action) => action(),
    result: value => process.stdout.write(JSON.stringify(value, null, 2) + '\n'),
    info: message => process.stderr.write(message + '\n'),
    selection: (label, value) => process.stderr.write(label + ': ' + clean(value) + '\n'),
    permissions: () => process.stderr.write('In System Settings → Privacy & Security, enable Aglit AI in Screen Recording and Accessibility. Keep each pane open until its permission is granted. Previously denied permissions must be enabled there manually.\n'),
    browserExtension: value => process.stderr.write('In Chrome, open '+value.storeUrl+' and choose Add to Chrome. If installed but disabled, enable Aglit AI in chrome://extensions.\n'),
    finish() {},
  };
  const p = await import('@clack/prompts');
  p.intro('Aglit Computer Use');
  async function answer(promise) {
    const value = await promise;
    if (p.isCancel(value)) {
      p.cancel('Setup cancelled.');
      throw Object.assign(Error('Setup cancelled'), { cancelled: true });
    }
    return value;
  }
  return {
    interactive: true,
    name: initialValue => answer(p.text({ message: 'Name this computer', placeholder: initialValue, defaultValue: initialValue,
      validate: value => value && (!value.trim() || value.length > 100 || /[\x00-\x1f\x7f-\x9f]/.test(value)) ? 'Use 1–100 printable characters.' : undefined })),
    provider: (providers, preferred) => answer(p.select({ message: 'Choose your AI provider', initialValue: preferred,
      options: providers.map(value => ({ value, label: value === 'codex' ? 'Codex' : 'Claude' })) })),
    selection: (label, value) => p.log.step(clean(label) + '\n' + clean(value)),
    permissions: () => p.note('Enable Aglit AI in System Settings → Privacy & Security:\n1. Screen Recording (Screen & System Audio Recording on newer macOS)\n2. Accessibility\n\nSetup waits for each grant before opening the next pane.\nPreviously denied permissions must be enabled there manually.\nIf macOS asks you to quit and reopen Aglit AI, do so and rerun aglit init.', 'Allow screen sharing and input'),
    browserExtension: value => p.note('Open this listing in Chrome:\n' + clean(value.storeUrl) + '\n\nChoose Add to Chrome and approve the browser prompt.\nIf already installed but disabled, enable Aglit AI in chrome://extensions.\nSetup continues when the extension is installed and enabled.\nInstallation alone does not verify browser-control connectivity.', 'Add Aglit AI to Chrome'),
    teams(value) {
      const teams = teamsFromRoles(value);
      p.note(teams.length ? teams.map(team => `${clean(team.id)}  ${team.roles.map(clean).join(', ')}`).join('\n') : 'No team memberships.', 'Your teams');
      return teams;
    },
    pipelines(value) {
      p.note((value.devices.length ? value.devices.map(device => `${clean(device.name)}${device.platform ? ' · ' + clean(device.platform) : ''}`).join('\n') + '\n\n' : 'No authorized pipeline devices.\n\n') +
        'https://pipelines.aglit.ai/\nOpen the encrypted viewer with aglit pipelines --open.', 'Pipeline devices');
    },
    confirmAccount: email => answer(p.confirm({ message: `Register with ${clean(email)}?`, initialValue: true })),
    async step(label, action) {
      const spinner = p.spinner(); spinner.start(label);
      try { const value = await action(); spinner.stop(label); return value; }
      catch (error) { spinner.stop('Setup paused'); throw error; }
    },
    result(value) {
      if (value.product === 'Aglit Computer Use') {
        p.note([
          value.name && `Computer  ${clean(value.name)}`,
          value.email && `Account   ${clean(value.email)}`,
          `Runtime   ${value.running ? 'running' : value.installed ? 'stopped' : 'not installed'}`,
          value.mode && `Window    ${value.windowVisible ? 'open' : 'hidden'}`,
          `Access    ${value.connected ? 'connected' : value.enabled ? 'connecting' : 'disabled'}`,
          value.provider && `Provider  ${clean(value.provider)}`,
        ].filter(Boolean).join('\n'), 'This computer');
      } else p.log.info(JSON.stringify(value, null, 2));
    },
    info: message => p.log.info(clean(message)),
    finish: message => p.outro(message),
  };
}

module.exports = { createUi, teamsFromRoles };
