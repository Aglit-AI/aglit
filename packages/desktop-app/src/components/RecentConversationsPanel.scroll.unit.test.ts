import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const source = ts.createSourceFile(
  'RecentConversationsPanel.tsx',
  fs.readFileSync(path.join(__dirname, 'RecentConversationsPanel.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let callback: ts.Node;
const visit = (node: ts.Node) => {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(source) === 'runHistoryScrollChecks' &&
    node.initializer &&
    ts.isCallExpression(node.initializer)
  )
    callback = node.initializer.arguments[0];
  ts.forEachChild(node, visit);
};
visit(source);
const compiled = ts.transpileModule(`module.exports = ${callback!.getText(source)};`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
function check(
  dimensions: { scrollTop: number; scrollHeight: number; clientHeight: number },
  searching = false
) {
  const loadMore = jest.fn();
  const context = vm.createContext({
    module: { exports: null },
    conversationListRef: { current: dimensions },
    hideHeader: true,
    showSearchResults: searching,
    handleLoadMoreHistory: loadMore,
  });
  vm.runInContext(compiled, context);
  context.module.exports();
  return loadMore;
}
it('fills the header list when a filtered first page cannot scroll yet', () => {
  expect(check({ scrollTop: 0, scrollHeight: 400, clientHeight: 500 })).toHaveBeenCalledTimes(1);
});
it('loads the next page near the bottom and leaves the middle of a scrollable list alone', () => {
  expect(check({ scrollTop: 650, scrollHeight: 1200, clientHeight: 500 })).toHaveBeenCalledTimes(1);
  expect(check({ scrollTop: 100, scrollHeight: 1200, clientHeight: 500 })).not.toHaveBeenCalled();
});
it('does not fetch history pages while showing search results', () => {
  expect(
    check({ scrollTop: 0, scrollHeight: 400, clientHeight: 500 }, true)
  ).not.toHaveBeenCalled();
});
