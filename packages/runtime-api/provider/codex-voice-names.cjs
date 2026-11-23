'use strict';
// Dependency-free voice names shared with the renderer. Kept apart from
// codex-voice.cjs so browser bundles never pull in prompt.cjs.

/** Codex's RPC voice field is an enum. These transport aliases preserve the
 * selected Grok voice without sending an unknown enum to the shared harness. */
const grokWireVoices = Object.freeze({ eve: 'maple', ara: 'juniper', rex: 'breeze', sal: 'sol', leo: 'cove' });
function codexVoiceWireName(voice) { return Object.hasOwn(grokWireVoices, voice) ? grokWireVoices[voice] : voice; }
function grokVoiceFromCodexWire(voice) {
  if (Object.hasOwn(grokWireVoices, voice)) return voice;
  return Object.keys(grokWireVoices).find(value => grokWireVoices[value] === voice);
}
module.exports = { codexVoiceWireName, grokVoiceFromCodexWire };
