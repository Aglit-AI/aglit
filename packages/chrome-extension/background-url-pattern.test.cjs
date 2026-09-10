const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
const start = source.indexOf('function compileWildcardPattern(');
const end = source.indexOf('\nfunction normalizeAllowedOrigins(', start);
function context() {
  const ctx = vm.createContext({ patternCache: new Map() });
  vm.runInContext(source.slice(start, end), ctx);
  return ctx;
}
test('wildcards preserve literal URL boundaries and special characters', () => {
  const { compileWildcardPattern: compile } = context();
  const cases = [
    ['https://app.aglit.dev/*', 'https://app.aglit.dev/chats', true],
    ['https://app.aglit.dev/*', 'https://appXaglitXdev/chats', false],
    ['https://app.aglit.dev/*', 'https://evil.test/?next=https://app.aglit.dev/chats', false],
    ['https://app.aglit.dev/*', 'hXtXtXpXs://app.aglit.dev/chats', false],
    ['https://app.aglit.dev/*', 'https://app.aglit.dev.evil.test/chats', false],
    ['*://*.google.com/*', 'https://accounts.google.com/signin', true],
    ['https://host/?q=[a]+(b)', 'https://host/?q=[a]+(b)', true],
    ['abc', 'xabc', false],
    ['*', '', true],
    ['a**b*c', 'aXXbYYc', true],
    ['a*b*c', 'acb', false],
    ['ab*bc', 'abc', false],
    ['ab*bc', 'abbc', true],
    ['*ab*bc', 'abc', false],
    ['*ab*bc', 'abbc', true],
  ];
  for (const [pattern, url, expected] of cases) {
    assert.equal(compile(pattern).test(url), expected, pattern + ' => ' + url);
  }
});
test('long OAuth-like URLs and repeated wildcards cannot stall navigation', () => {
  const ctx = context();
  vm.runInContext(`
    const url = 'https://accounts.google.com/signin?continue=' +
      'https%3A%2F%2Fapp.aglit.dev%2F&scope='.repeat(4000);
    if (compileWildcardPattern('https://app.aglit.dev/*').test(url)) throw Error('origin mismatch');
    if (!compileWildcardPattern('*://*.google.com/*').test(url)) throw Error('google mismatch');
    if (compileWildcardPattern('*a'.repeat(40) + 'z').test('a'.repeat(100000))) throw Error('suffix mismatch');
  `, ctx, { timeout: 500 });
});
test('cached patterns retain stable semantics', () => {
  const { compileWildcardPattern: compile } = context();
  assert.equal(compile('a*b'), compile('a*b'));
  assert.equal(compile('a*b').test('ab'), true);
  assert.equal(compile('a*b').test('ax'), false);
});
