import assert from 'node:assert/strict';
import { MERIDIAN_AGLIT_PACKAGE } from '../dist/src/manifest.js';
import { MERIDIAN_CUSTOM_TOOL_ALLOWLIST } from '../dist/src/tools/index.js';

function run(): void {
  const manifest = MERIDIAN_AGLIT_PACKAGE;
  const { resources } = manifest;

  assert(resources.agents.length === 0, 'Expected no isolated agents in meridian-ai-aglit.');
  assert(resources.tasks.length === 2, 'Expected exactly 2 root-agent tasks.');
  assert(
    Array.isArray(resources.widgets) && resources.widgets.length === 1,
    'Expected exactly 1 widget.'
  );

  assert(
    MERIDIAN_CUSTOM_TOOL_ALLOWLIST.length === 0,
    'Expected no custom tools in Meridian allowlist; smoke task is CDP/system-tool based.'
  );

  const expectedTaskIds = new Set([
    'meridian-smoke-test-on-demand',
    'meridian-implement-feature-on-demand',
  ]);

  for (const taskTemplate of resources.tasks) {
    assert(expectedTaskIds.has(taskTemplate.id), `Unexpected task found: ${taskTemplate.id}`);
    assert(taskTemplate.runMode === 'on_demand', `Task ${taskTemplate.id} must be on_demand.`);
    assert(
      taskTemplate.task.trigger.length === 0,
      `Task ${taskTemplate.id} should have empty trigger for on-demand.`
    );

    const args = taskTemplate.task.sequence.tool.config.arguments as Record<string, unknown>;
    const message = String(args?.message || '');

    assert(args?.agent_id === 'root-agent', `Task ${taskTemplate.id} should target root-agent.`);

    if (taskTemplate.id === 'meridian-smoke-test-on-demand') {
      assert(
        /relaunch meridian|close existing meridian instances|remote-debugging-port/i.test(message),
        'Smoke test should mention Meridian bootstrap/relaunch with CDP.'
      );
      assert(
        /create a checker board/i.test(message),
        'Smoke test should mention requesting "create a checker board".'
      );
      assert(
        /click .*cell.*type/i.test(message),
        'Smoke test should mention clicking a cell and typing.'
      );
      assert(
        /checker board output|grid\/table\/pattern/i.test(message),
        'Smoke test should mention verifying checker board output.'
      );
      assert(/markdown table/i.test(message), 'Smoke test should require markdown table output.');
      assert(
        /p1_widget/i.test(message),
        'Smoke test should include p1_widget update instructions.'
      );
      assert(
        !/custom_meridian_app/i.test(message),
        'Smoke test should be CDP-first and must not reference custom_meridian_app.'
      );
    }

    if (taskTemplate.id === 'meridian-implement-feature-on-demand') {
      assert(
        /\/Users\/allen\/Projects\/meridian/i.test(message),
        'Implement task should include Meridian repo path.'
      );
      assert(/wait_for_message/i.test(message), 'Implement task should instruct wait_for_message.');
      assert(/p1_code/i.test(message), 'Implement task should instruct using p1_code.');
    }
  }

  const widget = resources.widgets?.[0];
  assert(widget?.id === 'meridian-feature-tests-widget', 'Widget id mismatch.');
  assert(widget?.primitive === 'csv_preview', 'Widget must use csv_preview primitive.');
  assert(
    widget?.updateTaskId === 'meridian-smoke-test-on-demand',
    'Widget must link to smoke-test task.'
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: manifest.slug,
        tasks: resources.tasks.map(task => task.id),
        widgets: (resources.widgets || []).map(widgetDef => widgetDef.id),
      },
      null,
      2
    )
  );
}

run();
