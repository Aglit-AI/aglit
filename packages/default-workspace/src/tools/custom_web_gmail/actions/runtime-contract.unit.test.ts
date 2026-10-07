import assert from 'node:assert/strict';
import test from 'node:test';
import { executeScript, readPageInfo } from './generated/runtime.ts';

test('Gmail browser reads obey the strict execute_javascript contract and retain SDK time budgets', async () => {
  const calls: any[] = [];
  const runtime: any = {
    runTool: async (request: any) => {
      calls.push(request);
      assert.deepEqual(Object.keys(request.args).sort(), ['action', 'code', 'tabId']);
      assert.equal(request.args.action, 'execute_javascript');
      return { returnValue: { url: 'https://mail.google.com/mail/u/0/#sent', title: 'Sent' } };
    },
    unwrapToolResult: (response: any) => response,
  };
  const target = { tabId: '123', appId: 'com.google.Chrome' };
  assert.equal((await readPageInfo(runtime, target, 'Read mail')).title, 'Sent');
  assert.equal((await executeScript(runtime, target, 'document.title', 'Read evidence', 40_000)).title, 'Sent');
  assert.deepEqual(calls.map(call => call.timeoutMs), [20_000, 45_000]);
});
