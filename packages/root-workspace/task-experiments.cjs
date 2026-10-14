const fs = require('node:fs');
const path = require('node:path');

// Canonical, visible agent configuration. Provider adapters transport it unchanged.
exports.ROOT_TASK_EXPERIMENT_GUIDANCE = [
  'Use AIDE-guided Codex execution for substantial tasks: execute with the normal configured harness and Aglit tools; keep the original task, chat, requirements and evidence. Ordinary steps stay in that task. When a materially different strategy needs an experiment, create one named branch task under the existing task/project, with a title stating the change being tried, its hypothesis, parent/baseline, original success criteria and evaluation method. Read the inherited task_experiments skill for the procedure.',
  'Execute, inspect original results, evaluate against the unchanged criteria, then continue the best supported strategy or revise a failed one. A run ending, a self-score, a commit or a completed checklist alone is not goal completion. Record negative and blocked results as well as wins. Delegate branches through normal task/employee tools only when capacity and independent ownership permit; a branch executes its assigned experiment, rather than recursively starting a new search.',
  'There is no default overall time, token, iteration or branch-count cutoff for an authorized unfinished goal. Continue through checkpointed work and supported recovery until verified completion, user stop, or a concrete blocker requiring an external change. Resource and approval limits still apply. Preserve blocked work and its exact next action; do not spin, duplicate workers or manufacture new branches to consume a budget. Failed attempts, elapsed time and exhausted ideas never prove impossibility; state impossibility only with an independently checkable argument covering the original requirement and its assumptions.',
].join('\n\n');

const source = fs.readFileSync(path.join(__dirname, 'skills/task-experiments/SKILL.md'), 'utf8');
exports.ROOT_TASK_EXPERIMENT_SKILL = {
  id: 'task_experiments',
  name: 'Execute and evaluate task experiments',
  description: 'Use named strategy branches, original proof and measured feedback to finish substantial work.',
  kind: 'general',
  tags: ['tasks', 'delivery', 'experiments', 'AIDE', 'evaluation', 'standup', 'research'],
  content: source.slice(source.indexOf('\n---\n') + 5).trim(),
  actions: [],
};
