import vm from 'node:vm';
import { expect, it } from '@jest/globals';
import { buildMobileWebViewDocumentBridge } from './mobileWebViewDocumentBridge';

it('does not replay employee setup for repeated navigation events in one document', () => {
  const context = vm.createContext({ window: { installs: 0, employee: 'A' } });
  const script = buildMobileWebViewDocumentBridge('window.installs++; window.employee = "A";', 'A');
  vm.runInContext(script, context);
  vm.runInContext('window.employee = "B";', context);
  for (let i = 0; i < 10; i++) vm.runInContext(script, context);
  expect(context.window).toMatchObject({ installs: 1, employee: 'B' });
});

it('installs updated credentials and installs again for a real new document', () => {
  const context = vm.createContext({ window: { installs: 0 } });
  vm.runInContext(buildMobileWebViewDocumentBridge('window.installs++; window.employee = "A";', 'A'), context);
  const next = buildMobileWebViewDocumentBridge('window.installs++; window.employee = "B";', 'B');
  vm.runInContext(next, context);
  expect(context.window).toMatchObject({ installs: 2, employee: 'B' });
  context.window = { installs: 0 };
  vm.runInContext(next, context);
  expect(context.window).toMatchObject({ installs: 1, employee: 'B' });
});
