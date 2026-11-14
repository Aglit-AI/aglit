const test = require('node:test');
const assert = require('node:assert/strict');
const { getCodeManagedRootSkills, isCodeManagedRootSkillId, withRootWorkspaceSkills } = require('./code-managed-skills.cjs');

const retiredId = 'root-workspace-root_manager_delivery';

test('refresh removes the saved retired manager export without altering custom skills', () => {
  const custom = { id: 'team-qa', name: 'Team QA', content: 'Use our test lane', actions: [] };
  const bareCustom = { id: 'root_manager_delivery', name: 'Custom coordination', content: 'User-authored instructions' };
  const saved = [{ id: retiredId, name: 'Old manager guidance', content: 'Stale role prompt' }, custom, bareCustom];
  const before = structuredClone(saved);
  const refreshed = withRootWorkspaceSkills(saved);
  assert.equal(refreshed.some(skill => skill.id === retiredId), false);
  assert.deepEqual(refreshed.find(skill => skill.id === custom.id), custom);
  assert.deepEqual(refreshed.find(skill => skill.id === bareCustom.id), bareCustom);
  assert.deepEqual(saved, before);
  assert.deepEqual(withRootWorkspaceSkills(refreshed), refreshed);
});

test('retired managed IDs remain reserved but are never materialized for an employee', () => {
  assert.equal(isCodeManagedRootSkillId(retiredId), true);
  assert.equal(isCodeManagedRootSkillId('root_manager_delivery'), false);
  const materialized = getCodeManagedRootSkills('verified-employee');
  assert.equal(materialized.some(skill => skill.id === retiredId), false);
  assert.ok(materialized.length > 0);
  assert.ok(materialized.every(skill => skill.readOnly && skill.employeeIds.includes('verified-employee')));
});
