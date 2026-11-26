'use strict';
// Protected sign-in fill for callers outside an Aglit chat, such as another
// agent's terminal. The saved value is read and entered by the Desktop runtime
// on this computer. This process only names the account and the target, holds
// the short-lived reference between two tool calls, and prints success or a
// reason. It never receives, prints or stores a secret, and it does not mark
// its calls as made by a person: any approval is answered in the Aglit app.
const reasons = {
  credential_not_configured: 'No saved credential for that account on this computer.',
  credential_reference_unavailable: 'The saved credential could not be used. Run the command again.',
  credential_unavailable: 'The saved credential could not be read on this computer.',
  secure_field_unavailable: 'No single visible password field matched on that page or window.',
  secure_input_unavailable: 'Protected input is not available on this computer for that target.',
  focused_text_field_unavailable: 'The target window is not in front.',
  target_changed: 'The tab or window is not on the expected page any more.',
  site_mismatch: 'That tab is not on the site this credential was saved for.',
  fill_unconfirmed: 'The field was written but could not be confirmed. Check the page before retrying.',
  no_prompt: 'No macOS password prompt is waiting.',
  approval_timeout: 'The action is still waiting for approval in the Aglit app on this computer. Approve it there, then run the command again.',
  ambiguous_account: 'More than one saved account matches. Pass --account with one of the listed names.',
};
const fail = (reason, extra = {}) => ({ success: false, reason, message: reasons[reason] ?? 'The password action could not finish.', ...extra });

function siteOf(values) {
  if (values.website) return String(values.website).trim().toLowerCase();
  if (values.origin) return new URL(values.origin).host;
  return undefined;
}
function validatePasswords(command, values) {
  const text = (name, max, pattern) => {
    const value = values[name];
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > max || pattern && !pattern.test(value)))
      throw Error('Invalid --' + name + '.');
  };
  if (values.timeout !== undefined && !/^[1-9][0-9]{0,2}$/.test(values.timeout)) throw Error('--timeout is a number of seconds from 5 to 900.');
  text('website', 253); text('account', 300); text('query', 200); text('selector', 512);
  text('tab', 16, /^[1-9][0-9]{0,15}$/); text('window', 16, /^[1-9][0-9]{0,15}$/);
  text('app', 255, /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,254}$/); text('chat', 200, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
  if (values.origin !== undefined && (typeof values.origin !== 'string' || !values.origin.startsWith('https://') ||
      !URL.canParse(values.origin) || new URL(values.origin).origin !== values.origin))
    throw Error('--origin must be an HTTPS origin without a path, for example https://accounts.google.com.');
  // These are returned to their caller as text, so asking for one here would put
  // it in this process and in a chat. They are not filled by this command.
  if (['phone-passcode','windows-pin','chrome-remote-desktop','remotedesktop.google.com','iphone'].includes(String(values.website ?? '').trim().toLowerCase()))
    throw Error('Device PINs and passcodes are not filled by this command.');
  if (command !== 'passwords-fill') return;
  const browser = values.tab !== undefined, desktop = values.app !== undefined || values.window !== undefined;
  if (Number(browser) + Number(desktop) + Number(values.prompt === true) !== 1)
    throw Error('Choose one target: --tab TAB_ID --selector CSS [--origin ORIGIN], --app APP_ID --window WINDOW_ID, or --prompt.');
  if (browser && !values.selector) throw Error('A browser fill needs --selector for the password field.');
  if (browser && !siteOf(values)) throw Error('A browser fill needs --website or --origin so the right saved account is used.');
  if (desktop && (!values.app || !values.window)) throw Error('A desktop fill needs both --app APP_ID and --window WINDOW_ID.');
  // Without a site the lookup would return a phone passcode to this process.
  if (desktop && !values.website) throw Error('A desktop fill needs --website system or --website app:BUNDLE_ID.');
}

async function passwordsCommand({ request, employee, command, values }) {
  const crypto = require('node:crypto');
  const waitMs = Math.min(Math.max(Number(values.timeout ?? 120), 5), 900) * 1000;
  let sessionId = values.chat || process.env.AGLIT_SESSION_ID;
  if (!sessionId) {
    // References and browser tabs are scoped to one chat on this computer.
    const session = await request({ method: 'POST', path: '/chats/init', body: { employeeId: employee, focus: false, context: 'Protected sign-in fill' } });
    sessionId = session.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) throw Error('A chat for the protected fill could not be created.');
    process.stderr.write('Chat ' + sessionId + ' (pass --chat ' + sessionId + ' to reuse it)\n');
  }
  const tool = async (name, args, reason, approvalRequest) => {
    const id = crypto.randomUUID();
    // This caller is not a person, so the runtime may hold the action for approval
    // in the Aglit app on this computer. Say so, and stop waiting after a limit;
    // the approval is answered there, never by this command.
    const notice = setTimeout(() => process.stderr.write('Waiting for approval in the Aglit app on this computer (' + name + ')…\n'), 5000);
    let limit;
    const response = await Promise.race([
      request({ method: 'POST', path: '/agents/' + employee + '/tools/execute', body: { jsonrpc: '2.0', id, method: 'tools/call',
        params: { name, arguments: { ...args, x_aglit_ai_tool_reason: reason,
          ...(approvalRequest ? { x_aglit_ai_approval_request: approvalRequest } : {}) } },
        _meta: { source: 'automation', stream: false, sessionId, conversationSessionId: sessionId } } }),
      new Promise(resolve => { limit = setTimeout(() => resolve(null), waitMs); }),
    ]).finally(() => { clearTimeout(notice); clearTimeout(limit); });
    if (response === null) throw Object.assign(Error('approval_timeout'), { approvalTimeout: true });
    if (response?.id !== id) throw Error('Tool response identity differs.');
    if (response.error) throw Error(response.error.message || 'Tool request rejected.');
    const result = response.result ?? {};
    const text = (result.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
    let value = result._meta?.result ?? result.structuredContent;
    if (value === undefined) { try { value = JSON.parse(text.slice(0, text.lastIndexOf('}') + 1)); } catch { value = undefined; } }
    return { value: value && typeof value === 'object' ? value : {}, isError: result.isError === true, text };
  };
  const website = siteOf(values);
  if (command === 'passwords-list') {
    const listed = await tool('p1_passwords', { action: 'list', ...(values.query ? { query: values.query } : {}) }, 'List saved credential names');
    if (listed.isError) return fail('credential_unavailable', { message: listed.text.split('\n')[0].slice(0, 300) });
    return { success: true, credentials: (listed.value.credentials ?? []).map(({ website, username, description }) => ({ website, username, description })) };
  }
  const system = values.prompt === true || website === 'system';
  let account = values.account;
  if (!account && !system) {
    // Pick the saved account for the site on screen when exactly one exists.
    // An empty account never matches; the reply carries the site name the store uses.
    const lookup = await tool('p1_passwords', { action: 'get', website: values.website ?? values.origin, username: '' }, 'Resolve the site name');
    const site = typeof lookup.value.website === 'string' && lookup.value.website ? lookup.value.website : website;
    const listed = await tool('p1_passwords', { action: 'list' }, 'Find the saved account for this site');
    const names = [...new Set((listed.value.credentials ?? []).filter(row => row.website === site && row.username).map(row => row.username))];
    if (names.length !== 1) return fail(names.length ? 'ambiguous_account' : 'credential_not_configured', { website: site, accounts: names });
    [account] = names;
  }
  const found = await tool('p1_passwords', { action: 'get', website: system ? 'system' : values.website ?? values.origin,
    ...(account ? { username: account } : {}) }, 'Look up the saved credential for a protected fill');
  if (found.isError) return fail('credential_unavailable', { message: found.text.split('\n')[0].slice(0, 300) });
  const reference = found.value.credential_id;
  if (found.value.success !== true || typeof reference !== 'string')
    return fail(found.value.reason === 'credential_not_configured' ? 'credential_not_configured' : 'credential_unavailable',
      { website: found.value.website ?? website, username: account ?? '' });
  const target = { website: found.value.website, username: found.value.username };
  // The approval card names the account and the site, not only a tab number.
  const clean = input => String(input ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 120);
  const asking = 'Enter the saved password for ' + clean(target.username || 'this computer') + ' (' + clean(target.website) + ') into ' +
    (values.prompt === true ? 'the waiting macOS password prompt' : values.tab !== undefined ? 'browser tab ' + values.tab + (values.origin ? ' on ' + values.origin : '') : 'window ' + values.window + ' of ' + clean(values.app)) + '?';
  let filled;
  if (values.prompt === true) {
    const prompt = await tool('p1_computer_use', { action: 'inspect_system_prompt' }, 'Inspect the waiting macOS password prompt');
    const challenge = prompt.value.challenge_id ?? prompt.value.challengeId ?? prompt.value.prompt?.challenge_id;
    if (prompt.value.status !== 'pending' || typeof challenge !== 'string')
      return fail(prompt.value.status === 'no_prompt' ? 'no_prompt' : 'secure_input_unavailable', target);
    filled = await tool('p1_computer_use', { action: 'respond_system_prompt', challenge_id: challenge, response: 'allow_once', credential_id: reference },
      'Answer the macOS password prompt with the saved credential', asking);
    if (filled.value.status === 'responded') return { success: true, status: 'filled', ...target };
  } else if (values.tab !== undefined) {
    filled = await tool('p1_browser_use', { action: 'fill_saved_password', tab_id: values.tab, selector: values.selector,
      ...(values.origin ? { expected_origin: values.origin } : {}), credential_id: reference }, 'Fill the saved password into the sign-in page', asking);
  } else {
    filled = await tool('p1_computer_use', { action: 'fill_saved_password', app_id: values.app, window_id: values.window, credential_id: reference },
      'Fill the saved password into the app window', asking);
  }
  if (filled.value.success === true && filled.value.status === 'filled') return { success: true, status: 'filled', ...target };
  const status = filled.value.status ?? filled.value.reason;
  return fail(typeof status === 'string' && Object.hasOwn(reasons, status) ? status : 'fill_unconfirmed',
    { ...target, ...(filled.isError ? { message: filled.text.split('\n')[0].slice(0, 300) } : {}) });
}
function formatPasswords(command, value) {
  const clean = input => String(input ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
  if (command === 'passwords-list' && value.success)
    return ['WEBSITE\tACCOUNT\tDESCRIPTION', ...value.credentials.map(row => [row.website, row.username, row.description].map(clean).join('\t'))].join('\n') + '\n';
  if (value.success) return 'Filled the saved password for ' + clean(value.username || 'this computer') + ' (' + clean(value.website) + ').\n';
  return 'Not filled: ' + clean(value.message) + (value.accounts?.length ? ' Accounts: ' + value.accounts.map(clean).join(', ') : '') + '\n';
}
async function passwordsCommandBounded(input) {
  try { return await passwordsCommand(input); }
  catch (error) {
    if (!error?.approvalTimeout) throw error;
    // Leave no pending socket: the held action stays in the app for the person.
    setTimeout(() => process.exit(process.exitCode ?? 2), 50).unref();
    process.exitCode = 2;
    return fail('approval_timeout');
  }
}
module.exports = { passwordsCommand: passwordsCommandBounded, validatePasswords, formatPasswords };
