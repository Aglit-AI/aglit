'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { capacityFromIdlePercent } = require('./cpu-work-capacity');

test('reserves one finite worker while CPU idle is below the target', () => {
  assert.deepEqual(capacityFromIdlePercent(0, 8), {
    idlePercent: 0,
    freeCores: 0,
    finiteWorkSlots: 1,
    buildMaxProcs: 1,
  });
  assert.equal(capacityFromIdlePercent(25, 8).finiteWorkSlots, 1);
});

test('permits a second finite worker only with ample idle CPU', () => {
  assert.equal(capacityFromIdlePercent(40, 8).finiteWorkSlots, 1);
  assert.equal(capacityFromIdlePercent(45, 8).finiteWorkSlots, 2);
  assert.equal(capacityFromIdlePercent(45, 8).buildMaxProcs, 1);
  assert.equal(capacityFromIdlePercent(45, 4).finiteWorkSlots, 1);
});
