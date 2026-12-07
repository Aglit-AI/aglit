'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { format } = require('../src/management.cjs');

test('active task create explains that saving does not confirm a run', () => {
  const output = format('tasks-create', { task: { name: 'Probe', status: 'active' } });
  assert.match(output, /Saved; startup not confirmed/);
  assert.match(output, /open the task in Aglit and choose Run/);
});

test('draft task create does not show active startup guidance', () => {
  const output = format('tasks-create', { task: { name: 'Probe', status: 'draft' } });
  assert.match(output, /Status: draft/);
  assert.doesNotMatch(output, /startup not confirmed/);
});
