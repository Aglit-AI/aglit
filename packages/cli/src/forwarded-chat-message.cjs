'use strict';
// The source session is a display label, never receiving execution authority.
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function encodeForwardedChatMessage(message, sourceSessionId, hints) {
  return JSON.stringify(sourceSessionId || hints ? {message, sourceSessionId, hints} : message);
}
function decodeForwardedChatMessage(text) {
  let value;
  try { value = JSON.parse(text); }
  catch { throw Error('Incomplete forwarded chat message.'); }
  if (typeof value === 'string') return {message:value};
  if (!value || typeof value.message !== 'string' ||
      (value.sourceSessionId === undefined ? !value.hints : typeof value.sourceSessionId !== 'string' || !uuid.test(value.sourceSessionId)))
    throw Error('Invalid forwarded chat message.');
  return {message:value.message,sourceSessionId:value.sourceSessionId,hints:value.hints};
}
module.exports = {encodeForwardedChatMessage, decodeForwardedChatMessage};
