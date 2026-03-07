import assert from 'node:assert/strict';
import { MERIDIAN_AGLIT_PACKAGE } from '../dist/src/manifest.js';
import { MERIDIAN_CUSTOM_TOOL_ALLOWLIST } from '../dist/src/tools/index.js';
import { MERIDIAN_LUCAS_AGENT_ID } from '../dist/src/agents/index.js';

function run(): void {
  const manifest = MERIDIAN_AGLIT_PACKAGE;
  const { resources } = manifest;

  assert(resources.agents.length === 1, 'Expected exactly 1 Meridian agent.');
  assert(resources.tasks.length === 2, 'Expected exactly 2 on-demand Meridian tasks.');
  assert(
    Array.isArray(resources.widgets) && resources.widgets.length === 1,
    'Expected exactly 1 widget.'
  );

  assert(
    MERIDIAN_CUSTOM_TOOL_ALLOWLIST.length === 1,
    'Expected Meridian custom tool allowlist to include only AI tool.'
  );
  assert(
    MERIDIAN_CUSTOM_TOOL_ALLOWLIST.includes('custom_meridian_ai'),
    'Expected custom_meridian_ai in Meridian allowlist.'
  );

  const agent = resources.agents[0];
  assert(agent?.id === MERIDIAN_LUCAS_AGENT_ID, 'Expected Meridian Lucas agent id.');
  assert(agent?.name === 'Lucas (Meridian)', 'Expected Meridian Lucas agent name.');
  assert(
    manifest.primaryAssistantAgentId === MERIDIAN_LUCAS_AGENT_ID,
    'Manifest should define the Meridian Lucas agent as the primary assistant.'
  );
  assert(
    manifest.primaryAssistantName === 'Lucas (Meridian)',
    'Manifest should define Lucas (Meridian) as the primary assistant.'
  );
  assert(!agent?.securityConfig, 'Meridian Lucas should not enforce profile constraints.');
  assert(
    /\/Applications\/Meridian\.app/i.test(agent.systemPrompt || ''),
    'Meridian Lucas prompt should document the macOS Meridian app path.'
  );
  assert(
    /electronAutomationAppId="com\.meridian\.desktop"|windowId="electron-automation:com\.meridian\.desktop"/i.test(
      agent.systemPrompt || ''
    ),
    'Meridian Lucas prompt should document the canonical Meridian electron-automation target.'
  );
  assert(
    /do not derive .*bundle id|do not invent alternate app ids|do not invent alternate .*window ids/i.test(
      agent.systemPrompt || ''
    ),
    'Meridian Lucas prompt should forbid inventing alternate Meridian attach targets.'
  );
  assert(
    /right-side panel|right-side panel near the bottom|ask me anything about your spreadsheet/i.test(
      agent.systemPrompt || ''
    ),
    'Meridian Lucas prompt should describe the Meridian chat input location.'
  );
  assert(Array.isArray(agent?.toolIds), 'Expected Meridian Lucas toolIds to be configured.');
  const requiredTools = [
    'p1_chat',
    'p1_browser',
    'p1_terminal',
    'p1_code',
    'p1_custom',
    'custom_meridian_ai',
  ];
  for (const toolId of requiredTools) {
    assert(agent.toolIds.includes(toolId), `Expected Meridian Lucas to include ${toolId}.`);
  }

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

    assert(
      args?.agent_id === MERIDIAN_LUCAS_AGENT_ID,
      `Task ${taskTemplate.id} should target ${MERIDIAN_LUCAS_AGENT_ID}.`
    );

    if (taskTemplate.id === 'meridian-smoke-test-on-demand') {
      assert(
        /standard Meridian relaunch flow from the agent instructions|standard Meridian electron-automation target from the agent instructions/i.test(
          message
        ),
        'Smoke test should defer shared Meridian desktop context to the agent instructions.'
      );
      assert(
        /If the first attach attempt times out|retry exactly once|electron-automation configuration blocker/i.test(
          message
        ),
        'Smoke test should keep the attach retry/blocker policy explicit.'
      );
      assert(
        /p1_terminal with action="type"|action="type" \(not query\/read-only mode\)/i.test(message),
        'Smoke test should require p1_terminal action="type" for the shell command sequence.'
      );
      assert(
        /create a checker board/i.test(message),
        'Smoke test should mention requesting "create a checker board".'
      );
      assert(
        /click .*cell.*type|grid cell.*diag-1|type .*diag-1/i.test(message),
        'Smoke test should mention entering diag-1 in a grid cell.'
      );
      assert(
        /visible evidence|never mark pass without visible evidence|post-check p1_browser view/i.test(
          message
        ),
        'Smoke test should require explicit visible-evidence verification.'
      );
      assert(
        /post-generation view frame|never use fallback-\*\.png|newer view-\*\.png/i.test(message),
        'Smoke test should require final evidence frames to prefer post-generation view screenshots over fallback frames.'
      );
      assert(
        /rows strictly in check order|map each row to that check's own completion screenshot|complete\/mark each check before starting the next/i.test(
          message
        ),
        'Smoke test should enforce deterministic row ordering and per-check screenshot mapping.'
      );
      assert(
        /before attaching any screenshot[\s\S]*inspect that exact image file first|image does not clearly match the row claim[\s\S]*capture a fresh view/i.test(
          message
        ),
        'Smoke test should require inspecting each exact image before attaching it to markdown rows.'
      );
      assert(/markdown table/i.test(message), 'Smoke test should require markdown table output.');
      assert(
        !/custom_meridian_app/i.test(message),
        'Smoke test should be CDP-first and must not reference custom_meridian_app.'
      );
      assert(
        /never call p1_file image_to_text|read the p1_browser view images directly/i.test(message),
        'Smoke test should explicitly ban OCR/image_to_text and require direct image inspection.'
      );
      assert(
        !/use only:\s*.*p1_file/i.test(message),
        'Smoke test should not include p1_file in the allowed-tool list.'
      );
      assert(
        /right panel|x>=950|center-sheet coordinates/i.test(message),
        'Smoke test should constrain chat-input focus clicks to the right chat panel.'
      );
      assert(
        /targeted p1_browser scroll|generated output is not visible yet/i.test(message),
        'Smoke test should permit targeted scroll-and-refresh evidence when generated output is off-screen.'
      );
      assert(
        /check 2 guardrail[\s\S]*checkerboard pattern[\s\S]*before passing check 2/i.test(message),
        'Smoke test should require visible checkerboard completion before Check 2 can pass.'
      );
      assert(
        /include whether the failure was a timeout waiting for the debugging endpoint or a runtime-not-configured error/i.test(
          message
        ),
        'Smoke test should require blocker reporting to distinguish timeout vs runtime-not-configured attach failures.'
      );
    }

    if (taskTemplate.id === 'meridian-implement-feature-on-demand') {
      assert(
        !/\/Users\/allen\/Projects\/meridian/i.test(message),
        'Implement task should not hardcode a Meridian repo path.'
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
