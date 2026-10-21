import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const source=readFileSync(new URL('./customerSetupFailureMessage.ts',import.meta.url),'utf8');
const {customerSetupFailureMessage}=await import('data:text/javascript,'+encodeURIComponent(stripTypeScriptTypes(source)));
test('preserves the actionable storage cause from the actual Electron IPC failure',()=>{
 const actual=new Error("Error invoking remote method 'customer-first-party-setup': Error: More Mac storage is needed to download and prepare this mini computer");
 assert.equal(customerSetupFailureMessage(actual),'Your Mac needs more free storage to prepare your mini computer. Free up space, then try again.');
});
test('recognizes the official Codex requirement through the IPC wrapper',()=>{
 const reason='Install the official Codex app in Applications before signing in';
 assert.equal(customerSetupFailureMessage(new Error('Error invoking remote method: Error: '+reason)),reason);
});
test('does not disclose unexpected native diagnostics',()=>{
 assert.equal(customerSetupFailureMessage(new Error('Native read failed: secret-token=do-not-display')),'This setup step could not finish. Check the native window and try again.');
});

test('keeps the recovery action from an interrupted native download', () => {
  const message = 'The macOS download was interrupted. Retry setup to resume.';
  assert.equal(customerSetupFailureMessage(new Error("Error invoking remote method 'customer-first-party-setup': Error: " + message)), message);
});
