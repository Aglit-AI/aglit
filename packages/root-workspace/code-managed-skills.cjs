const { ROOT_GENERAL_SKILLS } = require('./skills.cjs');

const PREFIX = 'root-workspace-';
const TIMESTAMP = '2026-01-01T00:00:00.000Z';
const clone = value => JSON.parse(JSON.stringify(value));
const canonicalSkills = clone(ROOT_GENERAL_SKILLS);
const canonicalById = new Map(canonicalSkills.map(skill => [PREFIX + skill.id, skill]));
// Retired reserved exports must not survive as saved custom instructions.
const retiredIds = new Set([PREFIX + 'root_manager_delivery', PREFIX + 'task_experiments']);

function isCodeManagedRootSkillId(id) {
  return typeof id === 'string' && (canonicalById.has(id) || retiredIds.has(id));
}

function definition(id, skill) {
  const result = { ...clone(skill), id };
  delete result.employeeIds;
  return result;
}

function getCodeManagedRootSkills(employeeId) {
  const target = typeof employeeId === 'string' ? employeeId.trim() : '';
  const employeeIds = [...new Set(['root-agent', ...(target ? [target] : [])])];
  return [...canonicalById].map(([id, skill]) => ({
    ...definition(id, skill), readOnly: true,
    createdAt: TIMESTAMP, updatedAt: TIMESTAMP, employeeIds: [...employeeIds],
  }));
}

// Known reserved IDs belong exclusively to code. Stale exports are refreshed;
// unrelated IDs (including differing custom skills with a bare root ID) survive.
function withRootWorkspaceSkills(custom = []) {
  if (!Array.isArray(custom)) throw new TypeError('Workspace skills must be an array');
  const comparable = skill => {
    const value = { ...skill };
    // These fields describe persistence/display, not the skill's procedures.
    for (const key of ['id', 'employeeIds', 'createdAt', 'updatedAt', 'readOnly',
      'managedSource', 'managedSourceUrl']) delete value[key];
    if (value.actions === undefined) value.actions = [];
    if (Array.isArray(value.actions)) value.actions = value.actions.map(action => {
      const normalized = { ...action };
      delete normalized.displayName;
      return normalized;
    });
    const sorted = input => Array.isArray(input) ? input.map(sorted)
      : input && typeof input === 'object'
        ? Object.fromEntries(Object.keys(input).sort().map(key => [key, sorted(input[key])]))
        : input;
    return JSON.stringify(sorted(value));
  };
  const bareById = new Map(canonicalSkills.map(skill => [skill.id, skill]));
  const preserved = custom.filter(skill => {
    if (isCodeManagedRootSkillId(skill?.id)) return false;
    const canonical = bareById.get(skill?.id);
    return !canonical || comparable(skill) !== comparable(canonical);
  }).map(clone);
  return [...preserved, ...[...canonicalById].map(([id, skill]) => definition(id, skill))];
}

exports.getCodeManagedRootSkills = getCodeManagedRootSkills;
exports.isCodeManagedRootSkillId = isCodeManagedRootSkillId;
exports.withRootWorkspaceSkills = withRootWorkspaceSkills;
