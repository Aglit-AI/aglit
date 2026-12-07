'use strict';
// The source session is a display label, never receiving execution authority.
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function encodeForwardedChatMessage(message, sourceSessionId) {
  return JSON.stringify(sourceSessionId ? {message, sourceSessionId} : message);
}
function decodeForwardedChatMessage(text) {
  let value;
  try { value = JSON.parse(text); }
  catch { throw Error('Incomplete forwarded chat message.'); }
  if (typeof value === 'string') return {message:value};
  if (!value || typeof value.message !== 'string' ||
      typeof value.sourceSessionId !== 'string' || !uuid.test(value.sourceSessionId))
    throw Error('Invalid forwarded chat message.');
  return {message:value.message,sourceSessionId:value.sourceSessionId};
}
module.exports = {encodeForwardedChatMessage, decodeForwardedChatMessage};
