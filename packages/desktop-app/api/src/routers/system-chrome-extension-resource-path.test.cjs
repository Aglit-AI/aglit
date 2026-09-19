const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

test('managed Chrome extension lookup checks the canonical packaged macOS resource directory', () => {
  const source = fs.readFileSync(path.join(__dirname, 'system-router.ts'), 'utf8');

  assert.match(source, /process\.platform === 'darwin'/);
  assert.match(source, /'Aglit AI\.app'/);
  assert.match(source, /'Contents'/);
  assert.match(source, /'Resources'/);
  assert.match(source, /canonicalMacAppExtension \? \[canonicalMacAppExtension\] : \[\]/);
});
