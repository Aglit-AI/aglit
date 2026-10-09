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

function historyLoader(overrides: Record<string, unknown> = {}) {
  let node: ts.Node | undefined;
  const find = (candidate: ts.Node) => {
    if (
      ts.isVariableDeclaration(candidate) &&
      candidate.name.getText(source) === 'handleLoadMoreHistory' &&
      candidate.initializer &&
      ts.isCallExpression(candidate.initializer)
    )
      node = candidate.initializer.arguments[0];
    ts.forEachChild(candidate, find);
  };
  find(source);
  const fetchSummaries = jest.fn(async () => true);
  const context = vm.createContext({
    module: { exports: null },
    includeRecentHistory: true,
    hasMore: true,
    historyFetchInFlightRef: { current: false },
    isLoadingMoreHistory: false,
    summaries: [],
    nextHistoryOffset: 10,
    recentConversationsIdentityKey: 'mike',
    remoteAccountLabel: 'one@aglit.ai',
    lastHistoryPageAttemptRef: { current: null },
    setIsLoadingMoreHistory: jest.fn(),
    RECENT_CONVERSATIONS_PAGE_SIZE: 10,
    fetchSummaries,
    ...overrides,
  });
  vm.runInContext(
    ts.transpileModule(`module.exports = ${node!.getText(source)};`, {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText,
    context
  );
  return { context, fetchSummaries, load: context.module.exports as () => Promise<void> };
}

it('continues after a no-visible-match page using the consumed offset', async () => {
  const { load, fetchSummaries } = historyLoader();
  await load();
  expect(fetchSummaries).toHaveBeenCalledWith(10, 10);
});

it('bounds duplicate automatic requests while pending and after an unchanged page', async () => {
  let resolve!: () => void;
  const fetchSummaries = jest.fn(
    () =>
      new Promise<void>(done => {
        resolve = done;
      })
  );
  const { load } = historyLoader({ fetchSummaries });
  const first = load();
  const second = load();
  expect(fetchSummaries).toHaveBeenCalledTimes(1);
  resolve();
  await Promise.all([first, second]);
  await load();
  expect(fetchSummaries).toHaveBeenCalledTimes(1);
});

it('allows the next consumed page and a new employee scope, and excludes exhausted/in-flight history', async () => {
  const { context, load, fetchSummaries } = historyLoader();
  await load();
  context.nextHistoryOffset = 20;
  await load();
  context.recentConversationsIdentityKey = 'miki';
  context.nextHistoryOffset = 10;
  await load();
  expect(fetchSummaries.mock.calls).toEqual([
    [10, 10],
    [10, 20],
    [10, 10],
  ]);
  const exhausted = historyLoader({ hasMore: false });
  await exhausted.load();
  expect(exhausted.fetchSummaries).not.toHaveBeenCalled();
  const busy = historyLoader({ historyFetchInFlightRef: { current: true } });
  await busy.load();
  expect(busy.fetchSummaries).not.toHaveBeenCalled();
});
