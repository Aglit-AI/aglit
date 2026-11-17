import type { OpenAutomationNativeCall } from './open-automation-evidence';

/** Classify host-returned failures without copying page text, input or secrets into history. */
export function openAutomationErrorPreview(call: OpenAutomationNativeCall): { code: string; message: string } {
  const browser = call.backend === 'open-browser-use';
  const subject = browser ? 'browser' : 'application';
  const content = Array.isArray(call.result.content) ? call.result.content : [];
  const messages = content.filter(item => item?.type === 'text' && typeof item.text === 'string')
    .map(item => String(item.text).slice(0, 4096).replace(/^Error: /, '').trim());
  const matches = (pattern: RegExp) => messages.some(message => pattern.test(message));

  if (matches(/^Timed out after \d+ms waiting for CDP command\.$/i)) {
    return { code: 'browser_command_timeout', message:
      'The browser did not respond in time. The action may have completed. Check the page before trying again.' };
  }
  if (matches(/^(?:Open Browser Use request timed out: [\w.]+\.?|(?:WebSocket )?[Ss]ocket (?:closed|is not connected)\.?)$/)) {
    return { code: 'native_connection_lost', message:
      `The connection to the ${subject} was lost. The action may have completed. Reconnect and check its state before trying again.` };
  }
  if (matches(/^Cannot access a chrome-extension:\/\/ URL of different extension$/)) {
    return { code: 'browser_page_restricted', message:
      'Chrome does not allow automation on this extension page. Open a regular website to continue.' };
  }
  if (matches(/^(?:No tab with id: \d+\.?|No tab with given id found\.?|(?:Original )?[Nn]ative (?:app )?window is (?:closed or )?(?:unavailable|no longer available)\.?)$/)) {
    return { code: 'native_target_unavailable', message:
      `The ${browser ? 'tab' : 'window'} is closed or unavailable. Select an open ${browser ? 'tab' : 'window'} to continue.` };
  }
  return { code: 'native_action_failed', message:
    `The ${subject} action could not be completed. Its outcome is unconfirmed. Check the ${browser ? 'page' : 'window'} before trying again.` };
}
