/* Read-only, audited local runtime proof. Never falls through to another runtime. */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { callLocalSdkHttp } = require(process.env.AGLIT_SDK_MODULE_PATH || '@aglit-ai/sdk');
const configPath = process.argv[2];
assert(configPath, 'Provide the authorized development sdk-ipc.json path');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
assert(config.httpBaseUrl, 'Development runtime must publish its own HTTP endpoint');
const origin = new URL(config.httpBaseUrl).origin;
assert(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname), 'Local runtime only');
const employeeId = process.env.AGLIT_EMPLOYEE_ID;
assert(employeeId, 'Use the authenticated session agent');
const evidence = { observedAt: new Date().toISOString(), runtimeOrigin: origin, employeeId };
const pinnedFetch = async (url, options) => {
  assert.equal(new URL(url).origin, origin, 'Refusing runtime fallback');
  return fetch(url, options);
};
async function tool(name, args) {
  const response = await callLocalSdkHttp({
    method: 'POST', path: '/agents/' + encodeURIComponent(employeeId) + '/tools/execute',
    body: { jsonrpc: '2.0', id: 'canonical-progress-' + Date.now(), method: 'tools/call',
      params: { name, arguments: { ...args, x_aglit_ai_tool_reason: 'Verify canonical progress', x_aglit_ai_risk_score: 0 } },
      _meta: { sessionId: process.env.AGLIT_SESSION_ID, conversationSessionId: process.env.AGLIT_SESSION_ID } },
  }, { configPath, timeoutMs: 30000, fetch: pinnedFetch });
  assert(!response.error, JSON.stringify(response.error));
  const result = response.result;
  assert(result && !result.isError, JSON.stringify(result?.content));
  return result.structuredContent || result._meta?.result ||
    (result.content?.find(item => item.type === 'text' && item.text?.trim().startsWith('{'))?.text
      ? JSON.parse(result.content.find(item => item.type === 'text' && item.text?.trim().startsWith('{')).text) : result);
}
function inspect(task) {
  assert(task.progress, 'Actual runtime must return canonical progress');
  assert.equal(task.percentageComplete, task.progress.percentageComplete);
  for (const stage of [task.progress, task.progress.implementation, task.progress.review, task.progress.deployment]) {
    assert(stage && stage.asOf && Object.hasOwn(stage, 'reason'));
    assert(Object.hasOwn(stage, 'completed') && Object.hasOwn(stage, 'total'));
  }
  return { id: task.id, percentageComplete: task.percentageComplete, progress: task.progress };
}
(async () => {
  const list = await tool('p1_task', { action: 'list', limit: 2, strict_workspace_scope: true });
  assert(Array.isArray(list.tasks), 'Bounded list must return tasks');
  assert(list.tasks.length <= 2, 'List page is bounded');
  evidence.list = { total: list.total, hasMore: list.hasMore, tasks: list.tasks.map(inspect) };
  assert(list.tasks.length, 'Need at least one actual scoped task for readback');
  const detail = await tool('p1_task', { action: 'get', taskId: list.tasks[0].id });
  evidence.get = inspect(detail.task);
  assert.equal(evidence.get.id, evidence.list.tasks[0].id);
  assert.equal(evidence.get.progress.basis, evidence.list.tasks[0].progress.basis);
  console.log(JSON.stringify(evidence, null, 2));
})().catch(error => { console.error(error.message); process.exitCode = 1; });