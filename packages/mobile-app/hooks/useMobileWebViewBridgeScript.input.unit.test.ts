import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));

test('translates native accessibility mutations into one bubbling input event', () => {
  const source = fs.readFileSync(
    path.resolve(testDirectory, 'useMobileWebViewBridgeScript.ts'),
    'utf8'
  );

  assert.match(source, /window\.__aglitMobileComposerValues \|\| new WeakMap\(\)/);
  assert.match(source, /document\.addEventListener\('input', rememberMobileComposerInput, true\)/);
  assert.match(source, /new InputEvent\('input'/);
  assert.match(source, /mobileComposerValues\.set\(composer, nextValue\)/);
  assert.match(source, /\{ childList: true, characterData: true, subtree: true \}/);
  assert.match(source, /window\.__aglitMobileComposerInputDispatching/);
});

test('keeps physical-device WebViews inspectable only in development builds', () => {
  const source = fs.readFileSync(
    path.resolve(testDirectory, '../components/pages/MobileAuthenticatedWebViewPage.tsx'),
    'utf8'
  );

  assert.match(source, /webviewDebuggingEnabled=\{__DEV__\}/);
  assert.match(source, /buildMobileWebViewInstanceKey\(\{ reloadKey, inspectable: __DEV__ \}\)/);
});

test('hands a rejected client encryption keypair to native regeneration', () => {
  const source = fs.readFileSync(
    path.resolve(testDirectory, 'useMobileWebViewBridgeScript.ts'),
    'utf8'
  );

  const webRepairReasons =
    source.match(/var canRepairInWebView =([\s\S]*?);\n        if \(/)?.[1] ?? '';
  assert.doesNotMatch(webRepairReasons, /client_key_mismatch/);
  assert.match(source, /reason === 'client_key_mismatch'[\s\S]*webRepairFailed: true/);
});
