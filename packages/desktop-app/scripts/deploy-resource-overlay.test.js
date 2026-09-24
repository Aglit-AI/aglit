const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { overlayManagedMacRuntimeResources } = require('./deploy');

test('sealed runtime deltas replace workspace and extension resources and preserve absent native resources', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-resource-overlay-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const delta = path.join(root, 'delta.app');
  const sealed = path.join(root, 'sealed.app');
  const file = (app, relative) => path.join(app, 'Contents', 'Resources', relative);
  const put = (app, relative, content) => {
    fs.mkdirSync(path.dirname(file(app, relative)), { recursive: true });
    fs.writeFileSync(file(app, relative), content);
  };
  put(sealed, 'workspaces/aglit/agent.json', JSON.stringify({version:38,toolIds:[]}));
  put(sealed, 'workspaces/aglit/retired.json', 'obsolete');
  put(sealed, 'chrome-extension/manifest.json', '{"version":"1.2.59"}');
  put(sealed, 'app.asar.unpacked/runtime.js', 'old runtime');
  put(sealed, 'native-helper', 'signed native bytes');
  put(delta, 'workspaces/aglit/agent.json', JSON.stringify({version:42,toolIds:['p1_passwords']}));
  put(delta, 'chrome-extension/manifest.json', '{"version":"1.2.60"}');
  put(delta, 'app.asar.unpacked/runtime.js', 'new runtime');
  overlayManagedMacRuntimeResources(delta, sealed);
  assert.deepEqual(JSON.parse(fs.readFileSync(file(sealed,'workspaces/aglit/agent.json'))), {version:42,toolIds:['p1_passwords']});
  assert.equal(fs.existsSync(file(sealed,'workspaces/aglit/retired.json')), false);
  assert.equal(JSON.parse(fs.readFileSync(file(sealed,'chrome-extension/manifest.json'))).version,'1.2.60');
  assert.equal(fs.readFileSync(file(sealed,'app.asar.unpacked/runtime.js'),'utf8'),'new runtime');
  assert.equal(fs.readFileSync(file(sealed,'native-helper'),'utf8'),'signed native bytes');
});
