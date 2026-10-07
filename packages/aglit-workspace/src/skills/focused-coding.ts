import { ROOT_CODING_SKILL } from '@aglit-ai/root-workspace';

/** Shared IC skill with Aglit repository validation details. */
export const FOCUSED_CODING_SKILL = {
  ...ROOT_CODING_SKILL,
  description: 'Implement Aglit coding tasks with focused validation and inspected evidence.',
  actions: ROOT_CODING_SKILL.actions.map(action => action.id === 'validate_change'
    ? { ...action, content: 'In aglit-ai, run pnpm test:focused -- <exact-test-file> and use the relevant modular check from the repository development-validation skill.\n\n' + action.content }
    : action),
};
