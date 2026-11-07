const guidance = require('./guidance.cjs');
const roles = require('./roles.cjs');
const skills = require('./skills.cjs');
exports.ROOT_COMMIT_GUIDANCE = guidance.ROOT_COMMIT_GUIDANCE;
exports.ROOT_TASK_CONTEXT_GUIDANCE = guidance.ROOT_TASK_CONTEXT_GUIDANCE;
exports.ROOT_WORKTREE_GUIDANCE = guidance.ROOT_WORKTREE_GUIDANCE;
exports.ROOT_DEVICE_RESOURCE_GUIDANCE = guidance.ROOT_DEVICE_RESOURCE_GUIDANCE;
exports.ROOT_PR_REVIEW_GUIDANCE = guidance.ROOT_PR_REVIEW_GUIDANCE;
exports.ROOT_MANAGER_ROLE_PROMPT = guidance.ROOT_MANAGER_ROLE_PROMPT;
exports.ROOT_MANAGER_DELIVERY_GUIDANCE = guidance.ROOT_MANAGER_DELIVERY_GUIDANCE;
exports.ROOT_IC_ROLE = roles.ROOT_IC_ROLE;
exports.ROOT_MANAGER_ROLE = roles.ROOT_MANAGER_ROLE;
exports.extendRootRole = roles.extendRootRole;
exports.extendRootIC = roles.extendRootIC;
exports.extendRootManager = roles.extendRootManager;
exports.ROOT_CODING_SKILL = skills.ROOT_CODING_SKILL;
exports.ROOT_MANAGER_SKILL = skills.ROOT_MANAGER_SKILL;
exports.ROOT_DEVICE_MANAGEMENT_SKILL = skills.ROOT_DEVICE_MANAGEMENT_SKILL;
exports.ROOT_GENERAL_SKILLS = skills.ROOT_GENERAL_SKILLS;
exports.ROOT_WORKSPACE_BASE = { roles: { ic: roles.ROOT_IC_ROLE, manager: roles.ROOT_MANAGER_ROLE }, resources: { skills: skills.ROOT_GENERAL_SKILLS } };

exports.ROOT_AGENT_CONFIGURATION_SKILL = skills.ROOT_AGENT_CONFIGURATION_SKILL;

exports.ROOT_ASSISTANT_SYSTEM_PROMPT = guidance.ROOT_ASSISTANT_SYSTEM_PROMPT;
exports.ROOT_PROMPT_INJECTION_GUIDANCE = guidance.ROOT_PROMPT_INJECTION_GUIDANCE;
exports.ROOT_EMPLOYEE_EMAIL_SKILL = skills.ROOT_EMPLOYEE_EMAIL_SKILL;

exports.ROOT_COMPLETION_PROOF_SKILL = skills.ROOT_COMPLETION_PROOF_SKILL;

exports.ROOT_MUSIC_CREATION_SKILL = skills.ROOT_MUSIC_CREATION_SKILL;
exports.ROOT_TASK_EXPERIMENT_SKILL = skills.ROOT_TASK_EXPERIMENT_SKILL;
exports.ROOT_PRIVATE_SITES_SKILL = skills.ROOT_PRIVATE_SITES_SKILL;
exports.ROOT_TASK_EXPERIMENT_GUIDANCE = guidance.ROOT_TASK_EXPERIMENT_GUIDANCE;

const codeManagedSkills = require('./code-managed-skills.cjs');
exports.getCodeManagedRootSkills = codeManagedSkills.getCodeManagedRootSkills;
exports.isCodeManagedRootSkillId = codeManagedSkills.isCodeManagedRootSkillId;
exports.withRootWorkspaceSkills = codeManagedSkills.withRootWorkspaceSkills;

exports.ROOT_DEVICE_CONTROL_SKILL = skills.ROOT_DEVICE_CONTROL_SKILL;

exports.ROOT_PUBLIC_SKILLS = skills.ROOT_PUBLIC_SKILLS;
