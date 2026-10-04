const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '../../..');
const instruction = 'Read the verified previous standup; when appropriate, use supported star controls in the verified user/chat scope to star the current standup and unstar only its predecessor, preserving unrelated user stars and history.';
function load(relative) {
  const context = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText, context);
  return context.exports;
}
test('standup skill exports the short scoped rotation instruction once', () => {
  const canonical = fs.readFileSync(path.join(root, 'codex-skills/aglit-team-standup/SKILL.md'), 'utf8').split('---').slice(2).join('---').trim();
  const exported = load('packages/aglit-workspace/src/skills/engineering-delivery.ts').ENGINEERING_DELIVERY_SKILLS.find(skill => skill.name === 'aglit-team-standup');
  assert.equal(exported.content, canonical);
  assert.deepEqual(Array.from(exported.agentIds), ['aglit-mike-agent', 'aglit-milly-agent']);
  assert.equal(canonical.split(instruction).length - 1, 1);
});
test('both default cadence tasks share the outcome prompt and preserve routing, cadence and approval gates', () => {
  const tasks = load('packages/aglit-workspace/src/tasks/manager-cadence-tasks.ts').MANAGER_CADENCE_TASKS;
  assert.equal(tasks.length, 2);
  for (const template of tasks) {
    const message = template.task.sequence.tool.config.arguments.message;
    assert.equal(message, tasks[0].task.sequence.tool.config.arguments.message);
    assert.equal(template.task.sequence.tool.config.arguments.create_session_id, '{{workflow.sessionId}}');
    assert.equal(template.task.sequence.tool.config.agentId, template.installOnManager.agentId);
    assert.equal(template.task.sequence.tool.config.metadata.taskExecution.autoApproveTools, false);
    assert.equal(template.task.trigger[0].cronExpression, '*/30 * * * *');
    assert.equal(template.task.trigger[0].timezone, 'America/Los_Angeles');
    assert.equal(template.task.reportHandoffPolicy, 'hourly_persistent_chat');
    assert.ok(!JSON.stringify(template).includes('defaultStarred'));
  }
});

test('shared base keeps long-session handoffs concise and preserves unfinished acceptance', () => {
  const shared = require('../../root-workspace');
  const instruction = 'Keep prompts and tasks small; when a session becomes long, continue unfinished work in a fresh bounded task with a brief handoff and project links, preserving durable project context without copying transcripts or claiming unfinished features delivered.';
  for (const content of [shared.ROOT_TASK_CONTEXT_GUIDANCE, shared.ROOT_CODING_SKILL.content, shared.ROOT_MANAGER_SKILL.content, shared.ROOT_MANAGER_ROLE.extendedSystemPrompt]) assert.equal(content.split(instruction).length - 1, 1);
});
