import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { getToolSchema } from '@aglit-ai/types';

// Execute the production hydration method without importing the service's runtime graph.
// This isolates provider/model/tool collaborators; it does not cover full service startup.
const source = ts.createSourceFile(
  'agent-management-service.ts',
  fs.readFileSync(path.join(__dirname, 'agent-management-service.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true
);
const service = source.statements.find(
  node => ts.isClassDeclaration(node) && node.name?.text === 'AgentManagementService'
) as ts.ClassDeclaration;
const method = service.members.find(
  node => ts.isMethodDeclaration(node) && node.name.getText(source) === 'hydrateRootAgentTools'
) as ts.MethodDeclaration;
const emitted = ts.transpileModule(
  `class HydrationHarness { ${ts.createPrinter().printNode(ts.EmitHint.Unspecified, method, source)} }`,
  { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }
).outputText;
const Harness = new Function('ROOT_AGENT_ID', 'getToolSchema', `${emitted}; return HydrationHarness;`)(
  'root-agent', getToolSchema
);

const createHarness = () => {
  const harness = new Harness();
  harness.ensureAgentProvider = jest.fn(async config => config);
  harness.applySystemModel = jest.fn(async config => config);
  harness.toolsProviderService = { getAllProviderTools: jest.fn(async () => [
    { id: 'p1_terminal', providerType: 'p1' },
  ]) };
  return harness;
};

it.each(['root-agent', 'configured-employee'])('preserves every explicitly configured phrase for %s', async id => {
  const harness = createHarness();
  const config = { id, toolIds: [], examplePhrases: [
    { phrase: 'Plain request' }, { phrase: 'Tagged request', tags: ['proactive'] },
  ] };
  expect(await harness.hydrateRootAgentTools(config)).toBe(config);
  expect(config.examplePhrases).toEqual([
    { phrase: 'Plain request' }, { phrase: 'Tagged request', tags: ['proactive'] },
  ]);
  expect(harness.toolsProviderService.getAllProviderTools).not.toHaveBeenCalled();
});

it('hydrates legacy root tools while keeping explicitly empty examples empty', async () => {
  const harness = createHarness();
  const result = await harness.hydrateRootAgentTools({ id: 'root-agent', examplePhrases: [] });
  expect(result.toolIds).toEqual(['p1_terminal']);
  expect(result.examplePhrases).toEqual([]);
  expect(harness.toolsProviderService.getAllProviderTools).toHaveBeenCalledTimes(1);
});
