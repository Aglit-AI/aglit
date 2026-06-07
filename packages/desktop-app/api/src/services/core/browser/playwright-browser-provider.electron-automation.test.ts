/// <reference types="jest" />

import { PlaywrightBrowserProvider } from './playwright-browser-provider';

type ElectronAutomationConfigShape = {
  port: number;
  host: string;
  updatedAt?: string;
  pid?: number;
  token?: string;
  appId?: string;
};

interface PrivatePlaywrightBrowserProvider extends PlaywrightBrowserProvider {
  isProcessAlive(pid: number | undefined): boolean;
  isLikelyElectronAutomationCommand(command: string, appId: string): boolean;
  areElectronAutomationConfigsEquivalent(
    left: ElectronAutomationConfigShape | null | undefined,
    right: ElectronAutomationConfigShape | null | undefined
  ): boolean;
  selectPreferredElectronAutomationConfig(
    current: ElectronAutomationConfigShape,
    candidates: Array<ElectronAutomationConfigShape | null | undefined>
  ): ElectronAutomationConfigShape | null;
  scoreElectronAutomationPage(page: { url: () => string }, appIdHint?: string): number;
  selectPreferredElectronAutomationPage(
    contexts: Array<{ pages: () => Array<{ url: () => string }> }>,
    appIdHint?: string
  ): { context: { pages: () => Array<{ url: () => string }> }; page: { url: () => string } } | null;
  shouldSuspendSessionWhenIdle(session: {
    runtime: 'chrome' | 'electron-automation' | 'aglit-self';
  }): boolean;
}

const createProvider = (): PrivatePlaywrightBrowserProvider =>
  Object.create(PlaywrightBrowserProvider.prototype) as PrivatePlaywrightBrowserProvider;

describe('PlaywrightBrowserProvider electron-automation config selection', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('treats equivalent configs as unchanged', () => {
    const provider = createProvider();
    const current: ElectronAutomationConfigShape = {
      port: 9333,
      host: '127.0.0.1',
      token: 'abc',
      pid: 4242,
    };
    const candidate: ElectronAutomationConfigShape = {
      port: 9333,
      host: '127.0.0.1',
      token: 'abc',
      pid: 4242,
    };

    expect(provider.areElectronAutomationConfigsEquivalent(current, candidate)).toBe(true);
    expect(provider.selectPreferredElectronAutomationConfig(current, [candidate])).toBeNull();
  });

  it('prefers candidate with a live pid', () => {
    const provider = createProvider();
    jest.spyOn(provider, 'isProcessAlive').mockImplementation(pid => pid === 2222);

    const current: ElectronAutomationConfigShape = {
      port: 7000,
      host: '127.0.0.1',
      updatedAt: new Date(Date.now() - 30_000).toISOString(),
      pid: 1111,
    };
    const liveCandidate: ElectronAutomationConfigShape = {
      port: 7010,
      host: '127.0.0.1',
      updatedAt: new Date(Date.now() - 90_000).toISOString(),
      pid: 2222,
    };

    const selected = provider.selectPreferredElectronAutomationConfig(current, [liveCandidate]);
    expect(selected).toEqual(liveCandidate);
  });

  it('prefers fresher config when process liveness is equal', () => {
    const provider = createProvider();
    jest.spyOn(provider, 'isProcessAlive').mockReturnValue(false);

    const current: ElectronAutomationConfigShape = {
      port: 7000,
      host: '127.0.0.1',
      updatedAt: new Date(Date.now() - 180_000).toISOString(),
    };
    const fresherCandidate: ElectronAutomationConfigShape = {
      port: 7001,
      host: '127.0.0.1',
      updatedAt: new Date().toISOString(),
    };

    const selected = provider.selectPreferredElectronAutomationConfig(current, [fresherCandidate]);
    expect(selected).toEqual(fresherCandidate);
  });

  it('rejects non-Electron process commands even when they contain meridian text', () => {
    const provider = createProvider();
    const codexLikeCommand =
      '/Users/allen/.cache/runtime/node /node_modules/@openai/codex/bin/codex.js exec "open -na /Applications/Meridian.app --args --remote-debugging-port=59218"';

    expect(provider.isLikelyElectronAutomationCommand(codexLikeCommand, 'meridian')).toBe(false);
  });

  it('accepts real Meridian Electron process commands', () => {
    const provider = createProvider();
    const meridianCommand =
      '/Applications/Meridian.app/Contents/MacOS/Meridian --remote-debugging-port=59218 --remote-debugging-address=127.0.0.1';

    expect(provider.isLikelyElectronAutomationCommand(meridianCommand, 'meridian')).toBe(true);
  });

  it('penalizes local CDP shell page and prefers renderer file URL', async () => {
    const provider = createProvider();
    const shellPage = { url: () => 'http://127.0.0.1:59218/' };
    const rendererPage = {
      url: () =>
        'file:///Applications/Meridian.app/Contents/Resources/app.asar/dist/renderer/index.html',
    };

    const shellScore = provider.scoreElectronAutomationPage(shellPage, 'meridian');
    const rendererScore = provider.scoreElectronAutomationPage(rendererPage, 'meridian');
    expect(shellScore).toBeLessThan(rendererScore);

    const selected = await provider.selectPreferredElectronAutomationPage(
      [{ pages: () => [shellPage, rendererPage] }],
      'meridian'
    );
    expect(selected?.page).toBe(rendererPage);
  });

  it('does not idle-suspend electron automation sessions', () => {
    const provider = createProvider();

    expect(provider.shouldSuspendSessionWhenIdle({ runtime: 'electron-automation' })).toBe(false);
    expect(provider.shouldSuspendSessionWhenIdle({ runtime: 'aglit-self' })).toBe(false);
    expect(provider.shouldSuspendSessionWhenIdle({ runtime: 'chrome' })).toBe(true);
  });
});
