import { resolveTerminalSdkModulePath } from './terminal-sdk-module-path';

describe('chat terminal SDK path', () => {
  it('uses the unpacked package when Electron resolves the virtual asar path', () => {
    const resolved = '/Applications/Aglit AI.app/Contents/Resources/app.asar/node_modules/@aglit-ai/sdk/dist/index.js';
    const expected = resolved.replace('/app.asar/', '/app.asar.unpacked/');
    expect(resolveTerminalSdkModulePath(resolved, path => path === expected)).toBe(expected);
  });

  it('keeps a development path and fails if the physical module is absent', () => {
    const resolved = '/project/node_modules/@aglit-ai/sdk/dist/index.js';
    expect(resolveTerminalSdkModulePath(resolved, path => path === resolved)).toBe(resolved);
    expect(() => resolveTerminalSdkModulePath(resolved, () => false)).toThrow(
      'Chat SDK module is unavailable on disk'
    );
  });
});
