import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// Execute production owner selection during a handoff without mounting streams.
const source = ts.createSourceFile('useRemoteAppBootstrap.tsx', fs.readFileSync(
  path.join(__dirname, 'useRemoteAppBootstrap.tsx'), 'utf8'
), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations: string[] = [];
const visit = (node: ts.Node) => {
  if (ts.isVariableDeclaration(node) && ['explicitWorkspaceAssistantAgentId', 'resolvedSessionInitAgentId'].includes(node.name.getText(source)))
    declarations.push(`const ${node.getText(source)};`);
  ts.forEachChild(node, visit);
};
visit(source);
const compiled = ts.transpileModule(declarations.join('\n') + '\nmodule.exports = resolvedSessionInitAgentId;', {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const selectOwner = (input: Record<string, unknown>) => {
  const context = vm.createContext({
    module: { exports: null }, effectiveRouteDeviceId: 'B', hasConcreteChatIdentity: true,
    explicitRouteAgentId: null, routeSessionInitAgentId: null, workspaceReferenceId: null,
    remoteResolvedContext: null, ROOT_AGENT_ID: 'root-agent',
    normalizeExplicitRemoteAgentId: (value: string | null) => value?.trim() || null,
    firstMeaningfulLabel: (...values: (string | null)[]) => values.find(value => value?.trim())?.trim() || null,
    ...input,
  });
  vm.runInContext(compiled, context);
  return context.module.exports;
};
it.each([null, { deviceId: 'A', resolvedAgentId: 'agent-A' }])('retains the recorded chat owner during metadata handoff (%s)', remoteResolvedContext => {
  expect(selectOwner({ routeSessionInitAgentId: 'agent-B', remoteResolvedContext })).toBe('agent-B');
});
it('never inserts the old employee or root owner into an unresolved concrete chat', () => {
  expect(selectOwner({ remoteResolvedContext: { deviceId: 'A', resolvedAgentId: 'agent-A' } })).toBeNull();
  expect(selectOwner({})).toBeNull();
});
it('uses resolved metadata only for the requested employee', () => {
  expect(selectOwner({ remoteResolvedContext: { deviceId: 'B', resolvedAgentId: 'agent-B' } })).toBe('agent-B');
});
it('retains the new-chat root default without reusing an old chat owner', () => {
  expect(selectOwner({ hasConcreteChatIdentity: false, routeSessionInitAgentId: 'old-owner' })).toBe('root-agent');
});
