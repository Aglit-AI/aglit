const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { resolveMobileReact } = require('./mobile-react-resolution');

test('mobile React wins over a hoisted desktop copy', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mobile-react-'));
  try {
    const mobileRoot = path.join(root, 'packages/mobile-app');
    for (const [dir, version] of [[root, '19.2.8'], [mobileRoot, '19.1.0']]) {
      const react = path.join(dir, 'node_modules/react');
      fs.mkdirSync(react, { recursive: true });
      fs.writeFileSync(path.join(react, 'package.json'), JSON.stringify({ name: 'react', version, main: 'index.js' }));
      fs.writeFileSync(path.join(react, 'index.js'), 'module.exports = {};');
    }
    const resolution = resolveMobileReact({ mobileRoot, expectedVersion: '19.1.0' });
    assert.equal(resolution.root, fs.realpathSync(path.join(mobileRoot, 'node_modules/react')));
    assert.equal(resolution.entry, fs.realpathSync(path.join(mobileRoot, 'node_modules/react/index.js')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a missing mobile dependency fails before hoisted desktop React can enter the bundle', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mobile-react-'));
  try {
    const react = path.join(root, 'node_modules/react');
    fs.mkdirSync(react, { recursive: true });
    fs.writeFileSync(path.join(react, 'package.json'), JSON.stringify({ name: 'react', version: '19.2.8', main: 'index.js' }));
    fs.writeFileSync(path.join(react, 'index.js'), 'module.exports = {};');
    const mobileRoot = path.join(root, 'packages/mobile-app');
    fs.mkdirSync(mobileRoot, { recursive: true });
    assert.throws(() => resolveMobileReact({ mobileRoot, expectedVersion: '19.1.0' }), /19\.1\.0; resolved 19\.2\.8/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
