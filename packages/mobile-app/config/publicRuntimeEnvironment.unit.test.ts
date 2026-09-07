import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { resolvePublicRuntimeEnvironment } from './publicRuntimeEnvironment';

test('selects configured platform, shared, and fallback endpoints in order', () => {
  const keys = [
    'EXPO_PUBLIC_API_BASE_URL',
    'EXPO_PUBLIC_API_BASE_URL_IOS',
    'EXPO_PUBLIC_API_BASE_URL_ANDROID',
  ];
  const before = keys.map(key => process.env[key]);
  try {
    process.env.EXPO_PUBLIC_API_BASE_URL = ' https://shared.invalid/api ';
    process.env.EXPO_PUBLIC_API_BASE_URL_IOS = ' https://ios.invalid/api ';
    process.env.EXPO_PUBLIC_API_BASE_URL_ANDROID = ' ';
    assert.equal(resolvePublicRuntimeEnvironment('API_BASE_URL', 'ios'), 'https://ios.invalid/api');
    assert.equal(
      resolvePublicRuntimeEnvironment('API_BASE_URL', 'android'),
      'https://shared.invalid/api'
    );
    delete process.env.EXPO_PUBLIC_API_BASE_URL;
    assert.equal(
      resolvePublicRuntimeEnvironment('API_BASE_URL', 'android', 'fallback'),
      'fallback'
    );
  } finally {
    keys.forEach((key, index) => {
      if (before[index] === undefined) delete process.env[key];
      else process.env[key] = before[index];
    });
  }
});

test('actual Expo transform exposes every public configuration access to Metro', () => {
  const require = createRequire(import.meta.url);
  const babel = require('@babel/core');
  const filename = new URL('./publicRuntimeEnvironment.ts', import.meta.url).pathname;
  const source = readFileSync(filename, 'utf8');
  const transformed = babel.transformSync(source, {
    filename,
    configFile: false,
    babelrc: false,
    presets: [require.resolve('babel-preset-expo')],
    caller: {
      name: 'metro',
      platform: 'ios',
      isDev: true,
      isServer: false,
      supportsStaticESM: true,
      metroSourceType: 'module',
    },
  }).code;
  assert.match(transformed, /expo\/virtual\/env/);
  assert.doesNotMatch(transformed, /process\.env/);
  const accesses = [...source.matchAll(/process\.env\.(EXPO_PUBLIC_\w+)/g)].map(match => match[1]);
  assert.equal(accesses.length, 45);
  for (const key of accesses)
    assert.ok(transformed.includes(key), `Missing bundled setting: ${key}`);
});
