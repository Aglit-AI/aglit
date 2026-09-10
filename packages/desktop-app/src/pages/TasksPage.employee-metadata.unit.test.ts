import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// Exercise the real memo projection without mounting the Tasks page's network effects.
const source = ts.createSourceFile(
  'TasksPage.tsx',
  fs.readFileSync(path.resolve(__dirname, 'TasksPage.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let projection: ts.ArrowFunction | undefined;
function visit(node: ts.Node): void {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(source) === 'headerSelectorDevices' &&
    node.initializer &&
    ts.isCallExpression(node.initializer)
  ) {
    const callback = node.initializer.arguments[0];
    if (callback && ts.isArrowFunction(callback)) projection = callback;
  }
  ts.forEachChild(node, visit);
}
visit(source);

it('preserves each employee’s backend metadata only from the selected device workspace', () => {
  if (!projection) throw new Error('Tasks employee projection is missing');
  const employees = ['Mike', 'Agle', 'Eglit', 'Miki'].map(name => ({
    name,
    deviceId: name.toLowerCase(),
    agentId: `agent-${name.toLowerCase()}`,
  }));
  const descriptions = ['Manager', 'Software engineer', 'Software engineer', 'Software engineer'];
  const remoteHeaderDevices = employees.map((employee, index) => ({
    deviceId: employee.deviceId,
    managedWorkspaces: [
      { workspaceId: 'other-workspace', primaryAssistantShortDescription: 'Other workspace' },
      {
        workspaceId: 'selected-workspace',
        primaryAssistantShortDescription: descriptions[index],
        primaryAssistantExamplePhrases: [`Ask ${employee.name}`],
      },
    ],
  }));
  const javascript = ts.transpileModule(`(${projection.getText(source)})()`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const result = vm.runInNewContext(javascript, {
    employeeDirectory: { owner: employees[0], employees },
    remoteHeaderDevices,
    selectedWorkspaceTaskScopeId: 'selected-workspace',
    selectedWorkspace: { label: 'Team', primaryAssistantShortDescription: 'Manager' },
  });
  expect(
    result.map((device: { managedWorkspaces: unknown[] }) => device.managedWorkspaces[0])
  ).toEqual(
    employees.map((employee, index) => ({
      workspaceId: 'selected-workspace',
      displayName: 'Team',
      primaryAssistantAgentId: employee.agentId,
      primaryAssistantName: employee.name,
      primaryAssistantShortDescription: descriptions[index],
      primaryAssistantExamplePhrases: [`Ask ${employee.name}`],
    }))
  );
});
