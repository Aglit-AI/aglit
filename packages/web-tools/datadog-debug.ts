import { TestHarness } from '@aglit-ai/testing';

(async () => {
  const harness = new TestHarness();
  const agent = await harness.createTestAgent({
    name: 'dd-debug',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_system'],
    hidden: true,
  });

  const result = await harness.executeCustomTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_datadog',
      payload: { action: 'create_api_key', apiKeyName: 'debug-key' },
    },
    agent.id,
    { timeout: 120000, sessionId: `datadog-debug-${Date.now()}` }
  );

  console.log('result', JSON.stringify(result, null, 2));
  await harness.cleanup();
})();
