import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const source=readFileSync(new URL('./customerSetupFailureMessage.ts',import.meta.url),'utf8');
const {customerSetupFailureMessage,customerSetupFailureDetails}=await import('data:text/javascript,'+encodeURIComponent(stripTypeScriptTypes(source)));
test('preserves the actionable storage cause from the actual Electron IPC failure',()=>{
 const actual=new Error("Error invoking remote method 'customer-first-party-setup': Error: More Mac storage is needed to download and prepare this mini computer");
 assert.equal(customerSetupFailureMessage(actual),'Your Mac needs more free storage to prepare your mini computer. Free up space, then try again.');
});
test('recognizes the official Codex requirement through the IPC wrapper',()=>{
 const reason='Install the official Codex app in Applications before signing in';
 assert.equal(customerSetupFailureMessage(new Error('Error invoking remote method: Error: '+reason)),reason);
});
test('does not disclose unexpected native diagnostics',()=>{
 assert.equal(customerSetupFailureMessage(new Error('Native read failed: secret-token=do-not-display')),'Setup couldn’t finish. Try again.');
});

test('keeps the recovery action from an interrupted native download', () => {
  const message = 'The macOS download was interrupted. Retry setup to resume.';
  assert.equal(customerSetupFailureMessage(new Error("Error invoking remote method 'customer-first-party-setup': Error: " + message)), message);
});

test('returns stable details for existing public setup causes', () => {
  for (const [reason, code] of [
    ['More Mac storage is needed to continue setup', 'SETUP_STORAGE_REQUIRED'],
    ['The macOS download was interrupted. Retry setup to resume.', 'SETUP_MACOS_DOWNLOAD_INTERRUPTED'],
    ['Microsoft requires a browser download. Open Microsoft download, then choose Use downloaded Windows.', 'SETUP_WINDOWS_DOWNLOAD_REQUIRED'],
    ['Current computer setup license acceptance required', 'SETUP_TERMS_REQUIRED'],
    ['Not enough memory to start this mini computer. Shut down or reduce another mini computer first.', 'SETUP_MEMORY_REQUIRED'],
    ['Unable to check mini computer memory use', 'SETUP_MEMORY_CHECK_FAILED'],
    ['Install the official Codex app in Applications before signing in', 'SETUP_CODEX_REQUIRED'],
    ['Provider sign-in did not complete', 'SETUP_PROVIDER_SIGN_IN_INCOMPLETE'],
  ]) {
    const error = new Error(`Error invoking remote method 'customer-first-party-setup': Error: ${reason}`);
    const details = customerSetupFailureDetails(error);
    assert.equal(details.code, code);
    assert.equal(details.message, customerSetupFailureMessage(error));
  }
});

test('identifies allowlisted publisher and native guard failures through Electron', () => {
  for (const [reason, code] of [
    ['Installed app changed or publisher admission unavailable; restart setup', 'SETUP_PUBLISHER_VERIFICATION_FAILED'],
    ['Customer setup command failed: codesign', 'SETUP_SIGNATURE_CHECK_FAILED'],
    ['Customer setup command failed: spctl', 'SETUP_MACOS_SECURITY_CHECK_FAILED'],
    ['Installed native guest publisher admission failed', 'SETUP_PUBLISHER_VERIFICATION_FAILED'],
    ['Guest release signature rejected', 'SETUP_PUBLISHER_VERIFICATION_FAILED'],
    ['Customer VM publisher artifact changed', 'SETUP_GUEST_ARCHIVE_CHANGED'],
    ['Native guest publisher directory changed', 'SETUP_NATIVE_OWNER_CHANGED'],
    ['Native guest publisher command did not settle', 'SETUP_NATIVE_OPERATION_UNSETTLED'],
  ]) {
    const details = customerSetupFailureDetails(new Error(`Error invoking remote method 'customer-first-party-setup': Error: ${reason}`));
    assert.equal(details.code, code);
    assert(!details.message.includes('Error invoking'));
  }
});

test('unknown failures expose only a fixed unknown code and safe message', () => {
  const secret = '/Users/private/account-token=do-not-display';
  for (const failure of [
    new Error(secret), secret, { message: secret, code: 'SETUP_STORAGE_REQUIRED' },
    new Error('Installed native guest publisher admission failed: ' + secret),
    Object.assign(new Error(secret), { code: 'SETUP_PUBLISHER_VERIFICATION_FAILED' }),
  ]) {
    assert.deepEqual(customerSetupFailureDetails(failure), { code: 'SETUP_UNKNOWN', message: 'Setup couldn’t finish. Try again.' });
    assert(!JSON.stringify(customerSetupFailureDetails(failure)).includes(secret));
  }
});


test('shows the proven first-party ENOENT without exposing native diagnostics', () => {
  const expected = { code: 'ENOENT', message: 'A file or program needed for setup couldn’t be found. Install the latest official Aglit release, then try again.' };
  for (const failure of [
    new Error("Error invoking remote method 'customer-first-party-setup': Error: ENOENT"),
    new Error("Error invoking remote method 'customer-first-party-setup': Error: ENOENT: no such file or directory, open '/Users/private/secret-token=never-render'"),
    Object.assign(new Error('/Users/private/secret-token=never-render'), { code: 'ENOENT' }),
  ]) assert.deepEqual(customerSetupFailureDetails(failure), expected);
  assert.equal(customerSetupFailureDetails(Object.assign(new Error('More Mac storage is needed to continue setup'), { code: 'ENOENT' })).code, 'SETUP_STORAGE_REQUIRED');
});

test('rejects claimed codes and unrelated or decorated native-code messages', () => {
  for (const failure of [
    { code: 'ENOENT', message: '/Users/private/secret-token=never-render' },
    'ENOENT', new Error('ENOENT'),
    new Error("Error invoking remote method 'untrusted-method': Error: ENOENT"),
    new Error("private prefix: Error invoking remote method 'customer-first-party-setup': Error: ENOENT"),
    new Error("Error invoking remote method 'customer-first-party-setup': Error: ENOENT /Users/private/secret-token=never-render"),
    new Error("Error invoking remote method 'customer-first-party-setup': Error: ENOENT-FORGED: private"),
    Object.assign(new Error('/Users/private/secret-token=never-render'), { code: 'EPRIVATE_SECRET' }),
    Object.create(Object.assign(new Error('private'), { code: 'ENOENT' })),
  ]) assert.deepEqual(customerSetupFailureDetails(failure), { code: 'SETUP_UNKNOWN', message: 'Setup couldn’t finish. Try again.' });
});
