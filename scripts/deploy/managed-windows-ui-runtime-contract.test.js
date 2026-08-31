const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const deploySource = fs.readFileSync(
  path.join(__dirname, '../../packages/desktop-app/scripts/deploy.js'),
  'utf8'
);

test('managed Windows runtime deltas build and stage changed desktop UI assets', () => {
  assert.match(
    deploySource,
    /const skipManagedUiBuild =\s*\(useUnpackedRuntimeOnly && preserveInstalledUi\) \|\|\s*process\.env\.AGLIT_MANAGED_FAST_SKIP_UI_BUILD === '1'/
  );
  assert.match(
    deploySource,
    /shouldRunManagedDesktopTarget\('build-ui', changedFiles\)[\s\S]*?fs\.cpSync\(buildSources\.desktopUiDist, path\.join\(unpackedRootDir, 'dist'\)/
  );
  assert.match(
    deploySource,
    /Included desktop UI dist in the managed Windows runtime-only payload\./
  );
});

test('mac-only runtime deltas preserve installed UI without invoking Vite', () => {
  assert.match(
    deploySource,
    /preserveInstalledUi: platforms\.size === 1 && platforms\.has\('mac'\)/
  );
  assert.match(
    deploySource,
    /useUnpackedRuntimeOnly && preserveInstalledUi/
  );
});

test('adapter-only mac runtime retries require runtime metadata but reuse canonical native helpers', () => {
  const reuseFunction = deploySource.match(
    /function reusePreparedManagedFastPayloads\([\s\S]*?\n\}/
  );
  assert.ok(reuseFunction, 'expected prepared managed payload reuse function');
  assert.match(reuseFunction[0], /fs\.existsSync\(buildInfoPath\)/);
  assert.doesNotMatch(reuseFunction[0], /screen-capture-helper\.app/);
});

test('deploy-script-only changes preserve Windows-native guest packages', () => {
  const match = deploySource.match(
    /function shouldIncludeManagedWindowsUnpackedRootNodeModules\(changedFiles\) \{[\s\S]*?\n\}/
  );
  assert.ok(match, 'expected Windows unpacked-root inclusion policy');
  assert.doesNotMatch(match[0], /packages\/desktop-app\/scripts\/deploy\.js/);
});
