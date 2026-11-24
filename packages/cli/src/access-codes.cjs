'use strict';
// Verification codes for viewers asking to reach this computer. The desktop app
// creates one per viewer; the person approves the viewer by typing its code there.
function line(entry) {
  const who = [entry.deviceLabel, entry.userEmail].filter(value => typeof value === 'string' && value).join(', ');
  const expires = new Date(entry.expiresAt);
  return `${entry.code}  ${who || 'Viewer'}${Number.isNaN(expires.getTime()) ? '' : ', expires ' + expires.toLocaleTimeString()}`;
}
async function read(control) {
  const result = await control('remote-codes');
  return Array.isArray(result?.codes) ? result.codes.filter(entry => entry && /^[0-9]{4,12}$/.test(entry.code)) : [];
}
async function showAccessCodes(control, ui) {
  let codes = [];
  try { codes = await read(control); } catch { /* An older desktop has no code list; the hint still applies. */ }
  for (const entry of codes) ui.info('Verification code: ' + line(entry));
  ui.info('When a browser or another computer asks to verify this one, run aglit access codes here to see its code.');
}
async function watchAccessCodes(control, ui, {delay = ms => new Promise(resolve => setTimeout(resolve, ms))} = {}) {
  ui.info('Showing verification codes for viewers asking to reach this computer. Enter a code where it was requested. Press Ctrl+C to stop.');
  const shown = new Set();
  for (;;) {
    for (const entry of await read(control)) {
      if (shown.has(entry.challengeId)) continue;
      shown.add(entry.challengeId);
      ui.info(line(entry));
    }
    await delay(2000);
  }
}
module.exports = { showAccessCodes, watchAccessCodes };
