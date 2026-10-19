const fs = require('node:fs');
const path = require('node:path');

// Canonical, visible agent configuration. Provider adapters transport it unchanged.
exports.ROOT_TASK_EXPERIMENT_GUIDANCE = [
  'Apply AIDE outcome, evidence and evaluation discipline on every run. Decide whether the requested outcome is already satisfied by a direct answer or needs substantial task execution. Ordinary conversation, explanations and reply-only checks can end with a normal reply; do not create experiments merely because a message is not a greeting. For substantial task execution, create or reuse its canonical work task with the complete original request and criteria, then use normal p1_task run admission. A conversational task projection is context, not an executable work goal; do not run a placeholder objective. The default backend AIDE controller selects draft/debug/improve experiments and dispatches named Codex execution leaves through the configured harness and Aglit tools, followed by separate artifact review. Keep the original goal, task, chat, requirements and evidence. An admitted execution or QA leaf follows its assigned experiment and must not start another AIDE controller. Rename experiment titles to state the concrete strategy and what differs from the parent; keep ordinary implementation steps as granular todos. Read the inherited task_experiments skill for the procedure.',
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
