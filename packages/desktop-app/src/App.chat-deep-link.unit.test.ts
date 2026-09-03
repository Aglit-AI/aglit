import fs from 'node:fs';
import path from 'node:path';

const appSource = fs.readFileSync(path.resolve(__dirname, './App.tsx'), 'utf8');
const electronMainSource = fs.readFileSync(
  path.resolve(__dirname, '../electron/main.ts'),
  'utf8'
);

describe('desktop chat deep-link routing', () => {
  const handlerStart = appSource.indexOf('// Handle chat deep links');
  const handlerEffectStart = appSource.indexOf('useEffect(() => {', handlerStart);
  const handlerEnd = appSource.indexOf('useEffect(() => {', handlerEffectStart + 1);
  const handlerSource = appSource.slice(handlerStart, handlerEnd);

  it('routes text-mode links to the exact persisted chat timeline', () => {
    expect(handlerStart).toBeGreaterThanOrEqual(0);
    expect(handlerEffectStart).toBeGreaterThan(handlerStart);
    expect(handlerEnd).toBeGreaterThan(handlerStart);
    expect(handlerSource).toContain("if (mode === 'text') {");
    expect(handlerSource).toContain('useRemoteRouteStore.getState().replaceRoute({');
    expect(handlerSource).toContain('deviceId: null');
    expect(handlerSource).toContain('workspaceId: null');
    expect(handlerSource).toContain("view: 'chat'");
    expect(handlerSource).toContain('sessionId,');
    expect(handlerSource).toContain("mode: 'text'");
    expect(handlerSource).toContain('agentId,');
    expect(handlerSource).toContain('sessionInitAgentId: agentId');
    expect(handlerSource).not.toContain('`/chats/${encodeURIComponent(sessionId)}`');
    expect(handlerSource).toContain("setCurrentView('chat')");
  });

  it('keeps voice-mode links on the avatar surface', () => {
    const timelineBranch = handlerSource.indexOf("if (mode === 'text') {");
    const avatarFallback = handlerSource.indexOf('await electronAPI.avatarMode.enable');

    expect(timelineBranch).toBeGreaterThanOrEqual(0);
    expect(avatarFallback).toBeGreaterThan(timelineBranch);
  });

  it('reveals Demo Mode and focuses the main window before focused deep-link dispatch', () => {
    const helperStart = electronMainSource.indexOf('const focusWindowAndSend = async');
    const helperEnd = electronMainSource.indexOf('const navigateToView = async', helperStart);
    const helperSource = electronMainSource.slice(helperStart, helperEnd);

    expect(helperStart).toBeGreaterThanOrEqual(0);
    expect(helperEnd).toBeGreaterThan(helperStart);
    expect(helperSource).toContain('await restoreFromMacDemoMode()');
    expect(helperSource).toContain('focusMainApplicationWindow()');
    expect(helperSource.indexOf('await restoreFromMacDemoMode()')).toBeLessThan(
      helperSource.indexOf('focusMainApplicationWindow()')
    );
    expect(helperSource.indexOf('focusMainApplicationWindow()')).toBeLessThan(
      helperSource.indexOf('sendToRendererWhenReady(channel, payload)', helperSource.indexOf('if (await'))
    );
  });

  it('does not reveal the local Electron product shell from chat deep links in hidden runtime', () => {
    expect(electronMainSource).toContain('const shouldSuppressLocalProductShellReveal = (): boolean =>');
    expect(electronMainSource).toContain(
      '[ManagedRuntime] Suppressing local product shell reveal; hosted web/mobile is the UI.'
    );
    expect(electronMainSource).toContain("logMacDockState('app:activate:hidden-runtime')");
    expect(electronMainSource).toContain(
      '[DeepLink] Skipping local chat window; hosted web/mobile is the product surface.'
    );
    const helperStart = electronMainSource.indexOf('const focusWindowAndSend = async');
    const helperEnd = electronMainSource.indexOf('const navigateToView = async', helperStart);
    const helperSource = electronMainSource.slice(helperStart, helperEnd);
    expect(helperSource).toContain('shouldSuppressLocalProductShellReveal()');
  });
});