const {test}=require('node:test'),assert=require('node:assert/strict');
const {resolveCodexDefaultSettings}=require('./codex-config.cjs');
test('Codex uses normal service tier while preserving requested reasoning effort',()=>{
 assert.equal(resolveCodexDefaultSettings({}).serviceTier,'default');
 assert.deepEqual(resolveCodexDefaultSettings({AGLIT_CODEX_REASONING_EFFORT:'high'}),{reasoningEffort:'high',serviceTier:'default'});
});
