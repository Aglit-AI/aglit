import 'reflect-metadata';
// Isolate external services; exercise the actual AgentTool methods without starting a runtime.
for (const dependency of [
  '../../../../agent/agent-memory-storage', '../../../../agent/agent-skills-storage',
  '../../../../agent/agent-suggested-phrases-storage', '../../../../default/agent-sync-service',
  '../../../../remote/remote-access-service', '../../../../auth/api-key-service',
  '../../../../agent/claude-desktop-agent-manager', '../../../../core/file-storage-manager',
  '../../../../provider/team-energy-service', '../../../../skills/skills-service',
  '../../../../workspace/workspace-service', '../../../../../utils/path-manager',
  './workspace-scope',
]) {
  jest.doMock(dependency, () => ({}), { virtual: true });
}
jest.mock('../base-agent-builder-tool', () => ({ BaseAgentBuilderTool: class {} }), { virtual: true });
jest.mock('../../../../agent/agent-system-prompt-service', () => ({
  buildSystemPromptWithAssets: (config: { systemPrompt: string }) => config.systemPrompt,
}));

const { AgentTool } = require('./agent-tool');
const tool = Object.create(AgentTool.prototype);
const config = {
  id: 'configured-agent', name: 'Configured agent', systemPrompt: 'Help with the request.',
  memoryEnabled: false,
  examplePhrases: [
    { phrase: 'Tagged example', tags: ['hero'] },
    { phrase: 'Proactive example', tags: ['proactive'] },
    { phrase: 'Builder example', tags: ['builder'] },
    'Plain example',
  ],
};

it('test payload includes every configured phrase even with a legacy filterTags input', async () => {
  const result = await tool.resolveAgentPayload({
    action: 'test', agentConfig: config, filterTags: ['hero'], maxPrompts: 10,
  });
  expect(result.isError).toBe(false);
  expect(result.prompts).toEqual(['Tagged example', 'Proactive example', 'Builder example', 'Plain example']);
  expect(result.maxPrompts).toBe(4);
});

it('deduplicates explicit prompts with configured phrases without mutating configuration', async () => {
  const result = await tool.resolveAgentPayload({
    action: 'test', agentConfig: config, prompts: ['  Plain example  ', 'Explicit request', ''],
  });
  expect(result.prompts).toEqual(['Plain example', 'Explicit request', 'Tagged example', 'Proactive example', 'Builder example']);
  expect(config.examplePhrases).toHaveLength(4);
});

it('empty root examples do not acquire injected prompts', async () => {
  const result = await tool.resolveAgentPayload({ action: 'test', agentConfig: { ...config, id: 'root-agent', examplePhrases: [] } });
  expect(result.isError).toBe(true);
  expect(result.error).toBe('No prompts available to run the agent test. Provide prompts explicitly or add example phrases to the agent.');
});

it('generated test schema rejects the removed filterTags input', () => {
  const Ajv = require('ajv');
  const { getToolActionInputSchema } = require('../../../../../../../../types/src/generated/tool-schemas');
  const validate = new Ajv({ strict: false }).compile(getToolActionInputSchema('p1_agent', 'test'));
  expect(validate({ action: 'test', agentConfig: config })).toBe(true);
  expect(validate({ action: 'test', agentConfig: config, filterTags: ['hero'] })).toBe(false);
  expect(validate.errors).toEqual(expect.arrayContaining([
    expect.objectContaining({ keyword: 'additionalProperties', params: { additionalProperty: 'filterTags' } }),
  ]));
});
