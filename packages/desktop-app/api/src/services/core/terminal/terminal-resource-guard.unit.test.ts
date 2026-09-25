/// <reference types="jest" />

import { assessTerminalCommandResourceRisk } from './terminal-resource-guard';

describe('terminal resource guard', () => {
  const originalOverride = process.env.AGLIT_ALLOW_EXPENSIVE_TERMINAL_COMMANDS;
  const originalBrowserLaunchOverride = process.env.AGLIT_ALLOW_TERMINAL_BROWSER_LAUNCH;

  afterEach(() => {
    if (originalOverride === undefined) {
      delete process.env.AGLIT_ALLOW_EXPENSIVE_TERMINAL_COMMANDS;
    } else {
      process.env.AGLIT_ALLOW_EXPENSIVE_TERMINAL_COMMANDS = originalOverride;
    }
    if (originalBrowserLaunchOverride === undefined) {
      delete process.env.AGLIT_ALLOW_TERMINAL_BROWSER_LAUNCH;
    } else {
      process.env.AGLIT_ALLOW_TERMINAL_BROWSER_LAUNCH = originalBrowserLaunchOverride;
    }
  });

  it('blocks broad disk scans over Aglit runtime state', () => {
    const result = assessTerminalCommandResourceRisk(
      'du -xhd 2 "/Users/admin/Library/Application Support/Aglit AI" ~/.aglit-ai'
    );

    expect(result.blocked).toBe(true);
    expect(result.reason).toContain('disk-usage scan');
  });

  it('blocks full-history patch searches', () => {
    const result = assessTerminalCommandResourceRisk(
      'git log --branches --tags --not --remotes=origin -G "oid sha256:" -p -U12'
    );

    expect(result.blocked).toBe(true);
    expect(result.reason).toContain('full-history patch search');
  });

  it('blocks manual recursive deploy cache deletion', () => {
    const result = assessTerminalCommandResourceRisk(
      'rm -rf /Applications/.aglit-deploys/generations/deploy-20260629-125450-dev-base'
    );

    expect(result.blocked).toBe(true);
    expect(result.reason).toContain('deploy generations');
  });

  it('allows bounded repo searches', () => {
    const result = assessTerminalCommandResourceRisk(
      'rg -n -m 80 "Iris" packages/aglit-workspace/src'
    );

    expect(result.blocked).toBe(false);
  });

  it('blocks terminal browser navigation that can steal the wrong Chrome profile', () => {
    const result = assessTerminalCommandResourceRisk(
      'open -a "Google Chrome" https://console.aglit.ai'
    );

    expect(result.blocked).toBe(true);
    expect(result.reason).toContain('wrong Chrome profile/window');
  });

  it('blocks AppleScript Chrome navigation from terminal commands', () => {
    const result = assessTerminalCommandResourceRisk(
      'osascript -e \'tell application "Google Chrome" to open location "https://console.aglit.ai"\''
    );

    expect(result.blocked).toBe(true);
    expect(result.reason).toContain('browser tool');
  });

  it('allows intentional browser launch debugging with an explicit override', () => {
    process.env.AGLIT_ALLOW_TERMINAL_BROWSER_LAUNCH = '1';

    const result = assessTerminalCommandResourceRisk('open https://console.aglit.ai');

    expect(result.blocked).toBe(false);
  });

  it('allows intentional maintenance with an explicit override', () => {
    process.env.AGLIT_ALLOW_EXPENSIVE_TERMINAL_COMMANDS = '1';

    const result = assessTerminalCommandResourceRisk(
      'du -xhd 2 "/Users/admin/Library/Application Support/Aglit AI"'
    );

    expect(result.blocked).toBe(false);
  });
});
