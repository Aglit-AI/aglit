import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useChatRouteTarget } from '../hooks/useChatRouteTarget';
import { RemoteChatLoadingState } from '../components/remote/RemoteChatLoadingState';
import { resolveChatRouteTarget } from '../utils/chatRouteTarget';

// Exercise the production route wrapper without mounting stream/native dependencies.
const source = ts.createSourceFile('RemoteChatPage.tsx', fs.readFileSync(
  path.join(__dirname, 'RemoteChatPage.tsx'), 'utf8'
), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const wrapper = source.statements.find(node =>
  ts.isFunctionDeclaration(node) && node.name?.text === 'RemoteChatPage'
)!;
const compiled = ts.transpileModule(wrapper.getText(source), {
  compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS },
}).outputText;

it('keeps an embedded cross-employee chat unmounted until destination authentication and read succeed', async () => {
  let scope = { authReady: true, activeContext: { deviceId: 'A', resolvedAgentId: 'agent-A' }, cacheEpoch: 0 };
  const read = jest.fn(async () => true);
  const replace = jest.fn();
  let savedChats: any[] = [];
  const context = vm.createContext({
    exports: {}, React, window, useCallback: React.useCallback, useRef: React.useRef, useState: React.useState,
    useRemoteRouteStore: () => ({ deviceId: 'B', replaceRoute: replace }),
    useRemoteScopeStore: () => scope,
    matchRemoteRoute: () => ({ page: 'chat', sessionId: 'chat-B' }),
    useChatRouteTarget, resolveChatRouteTarget, RemoteChatLoadingState,
    getRuntimeAPI: () => ({}), readChatRouteSession: read,
    useWebChatDockStore: Object.assign((select: any) => select({ accountScopeKey: 'account', chats: savedChats }), { getState: () => ({ accountScopeKey: 'account' }) }),
    useSessionConversationStore: { getState: () => ({ getConversation: () => null }) },
    ResolvedRemoteChatPage: () => React.createElement('div', null, 'Destination history'),
  });
  vm.runInContext(compiled, context);
  const Component = context.exports.RemoteChatPage;
  const view = render(React.createElement(Component, { embeddedPanel: true }));
  expect(screen.getByRole('status').textContent).toContain('Opening your chat');
  expect(read).not.toHaveBeenCalled();
  expect(screen.queryByText('Destination history')).toBeNull();
  scope = { ...scope, activeContext: { deviceId: 'B', resolvedAgentId: 'agent-B' } };
  view.rerender(React.createElement(Component, { embeddedPanel: true }));
  await waitFor(() => expect(screen.getByText('Destination history')).toBeTruthy());
  expect(read).toHaveBeenCalledWith({}, 'chat-B', { deviceId: 'B', agentId: 'agent-B' }, expect.objectContaining({ account: 'account', onAuthorized: expect.any(Function) }));
  expect(replace).not.toHaveBeenCalled();
  read.mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }));
  scope = { ...scope, cacheEpoch: 1 };
  view.rerender(React.createElement(Component, { embeddedPanel: true }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Chat unavailable'));
  expect(screen.queryByText('Destination history')).toBeNull();
  const previousReads = read.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading chat' }));
  await waitFor(() => expect(screen.getByText('Destination history')).toBeTruthy());
  expect(read).toHaveBeenCalledTimes(previousReads + 1);
  expect(replace).not.toHaveBeenCalled();
  // A known destination owner avoids waiting for native employee bootstrap.
  savedChats = [{ sessionId: 'chat-B', deviceId: 'B', agentId: 'agent-B' }];
  scope = { ...scope, activeContext: { deviceId: 'A', resolvedAgentId: 'agent-A' }, cacheEpoch: 2 };
  view.rerender(React.createElement(Component, { embeddedPanel: true }));
  await waitFor(() => expect(screen.getByText('Destination history')).toBeTruthy());
  expect(read).toHaveBeenLastCalledWith({}, 'chat-B', { deviceId: 'B', agentId: 'agent-B' }, expect.any(Object));
  read.mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }));
  scope = { ...scope, cacheEpoch: 3 };
  view.rerender(React.createElement(Component, { embeddedPanel: true }));
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(screen.queryByText('Destination history')).toBeNull();
});
