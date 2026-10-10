const fs = require('node:fs');
const path = require('node:path');
const directory = path.join(__dirname, 'skills/completion-proof');
const procedures = [
  ['phone_v2', 'Phone-focused proof v2', 'Preserved baseline for task-specific proof selection for phone viewing.', 'proof-guidance-v2-phone.md'],
  ['minimal_v1', 'Minimal proof v1', 'Preserved control for comparing proof guidance.', 'proof-guidance-v1-minimal.md'],
  ['evolve_skills', 'Evolve skills through real tasks', 'Compare a small candidate and encourage useful improvements through standups.', 'skill-experiments.md'],
  ['results_20261009', 'Real-chat proof results 2026-10-09', 'Six inspection trials, actual outcomes and remaining acceptance gaps.', 'proof-experiment-2026-10-09.md'],
  ['outcome_v3', 'Outcome-first proof v3 candidate', 'Compare evidence of the claimed outcome with files that merely describe it; not yet agent-trial validated.', 'proof-guidance-v3-outcome.md'],
  ['audit_20261009_evening', 'Recent saved-proof audit 2026-10-09 evening', 'Five inspected product proof cards, including a post-release receiving milestone, and concrete selection failures.', 'proof-audit-2026-10-09-evening.md'],
  ['short_hints_v4', 'Short proof hints v4 candidates', 'Four preserved short hint versions for bounded real-task comparisons.', 'proof-hints-v4-short.md'],
  ['rapidfire_20261009', 'Rapid-fire hint trial results', 'Six submitted real chats, five persisted outcomes, preview failures and unverified trials.', 'proof-experiment-2026-10-09-rapidfire.md'],
  ['ui_hints_v5', 'UI proof hints v5', 'Preserved generic, focus, before/after and component-crop comparisons.', 'proof-hints-v5-ui.md'],
  ['ui_results_20261009', 'Real UI proof results', 'Inspected saved navigation and modal proof, rejected crops and honest blocked search.', 'proof-experiment-2026-10-09-ui.md'],
  ['task_prompts_v7', 'Task-specific proof prompts v7', 'Core plus UI, PR, checks or reading guidance; preserves v6 regressions.', 'proof-prompts-v7-task-types.md'],
  ['existing_tasks', 'Improve proof in existing tasks', 'Reach ongoing todos and review historical attachments without resetting work.', 'proof-existing-tasks.md'],
  ['task_results_20261010', 'Real task-type proof results', 'Inspected PR, check and reading iterations with explicit acceptance limits.', 'proof-experiment-2026-10-10-task-types.md'],
  ['actionable_followup_v8', 'Actionable todo follow-up v8', 'Advance executable original work; preserve blocked acceptance and verify persisted completion.', 'proof-follow-up-v8.md'],
  ['design_review_v9', 'Inspect, improve and recapture v9', 'Review actual UI design and exact phone proof, then fix and inspect again before completion.', 'proof-review-loop-v9.md'],
  ['actual_result_v10', 'Actual result and explicit completion v10', 'Exercise fixed UI/bug behavior, inspect the real capture and explicitly mark verified todos done.', 'proof-guidance-v10-actual-result.md'],
];
// Native skill materialization writes actions/<index>.md. Keep the packaged
// canonical Markdown readable both in the checkout and in that runtime layout.
function runtimeLinks(source) {
  return source.replace(/\]\((?:references\/)?([^/)]+\.md)\)/g, (link, file) => {
    const index = procedures.findIndex(entry => entry[3] === file);
    return index < 0 ? link : `](actions/${index}.md)`;
  });
}
const source = fs.readFileSync(path.join(directory, 'SKILL.md'), 'utf8');
exports.ROOT_COMPLETION_PROOF_SKILL = {
  id: 'completion_proof', name: 'Completion proof',
  description: 'Choose matching phone-readable todo proof and evolve skills from real task evidence.',
  kind: 'general', tags: ['todo', 'proof', 'mobile', 'skills', 'standup'],
  content: runtimeLinks(source.slice(source.indexOf('\n---\n') + 5).trim()),
  actions: procedures.map(([id, name, description, file]) => ({
    id, name, description, tags: ['proof', 'skills'],
    content: runtimeLinks(fs.readFileSync(path.join(directory, 'references', file), 'utf8')).replaceAll('](actions/', '](./'),
  })),
};
