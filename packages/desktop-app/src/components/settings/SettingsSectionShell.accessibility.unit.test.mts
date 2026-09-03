import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(
  new URL('./SettingsSectionShell.tsx', import.meta.url),
  'utf8'
);

test('keeps the settings close control at least 44 points square', () => {
  const closeButton = source.match(
    /aria-label="Close settings"[\s\S]*?className="([^"]+)"/
  )?.[1];

  assert.ok(closeButton, 'settings close button class list was not found');
  assert.match(closeButton, /\bh-11\b/);
  assert.match(closeButton, /\bw-11\b/);
});

test('keeps small-viewport settings navigation below the close control', () => {
  assert.match(
    source,
    /className=\{useCompactLayout \? 'h-14' : 'h-14 md:hidden'\}/,
    'compact and responsive small-viewport settings navigation must both reserve a close-control row'
  );
});