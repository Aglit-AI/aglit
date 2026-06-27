/// <reference types="jest" />
/** @jest-environment node */

import {
  isPreservedRestartResourceProcessCommand,
  isProviderProcessCommand,
  isRestartResourceProcessCommand,
  selectStaleBridgeResourcePids,
  shouldPreserveRestartResourcesOnAppRestart,
} from './restart-resource-preservation';

const ORIGINAL_ENV = { ...process.env };

const restoreEnvValue = (key: string) => {
  const value = ORIGINAL_ENV[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
};

const resetPreservationEnv = () => {
  restoreEnvValue('AGLIT_MANAGED_DEVICE');
  restoreEnvValue('AGLIT_SUPERVISED_GENERATION');
  restoreEnvValue('AGLIT_DEPLOY_GENERATION_ID');
  restoreEnvValue('AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART');
  restoreEnvValue('AGLIT_PRESERVE_TOOL_RESOURCES_ON_APP_RESTART');
  restoreEnvValue('AGLIT_PRESERVE_PROVIDERS_ON_APP_RESTART');
  restoreEnvValue('AGLIT_PRESERVE_CODEX_ON_APP_RESTART');
};

describe('restart resource preservation', () => {
  beforeEach(() => {
    delete process.env.AGLIT_MANAGED_DEVICE;
    delete process.env.AGLIT_SUPERVISED_GENERATION;
    delete process.env.AGLIT_DEPLOY_GENERATION_ID;
    delete process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART;
    delete process.env.AGLIT_PRESERVE_TOOL_RESOURCES_ON_APP_RESTART;
    delete process.env.AGLIT_PRESERVE_PROVIDERS_ON_APP_RESTART;
    delete process.env.AGLIT_PRESERVE_CODEX_ON_APP_RESTART;
  });

  afterEach(resetPreservationEnv);

  it('classifies provider commands separately from tool-side restart resources', () => {
    expect(
      isProviderProcessCommand(
        '/Applications/Aglit AI.app/Contents/Resources/node_modules/.bin/codex'
      )
    ).toBe(true);
    expect(
      isProviderProcessCommand(
        '/Users/admin/Library/Application Support/Aglit AI/chrome-extension/chrome-native-host.js'
      )
    ).toBe(false);

    expect(isRestartResourceProcessCommand('/tmp/standalone/mcp-stdio-server.js')).toBe(true);
    expect(
      isRestartResourceProcessCommand(
        '/Users/admin/Library/Application Support/Aglit AI/chrome-extension/chrome-native-host.js'
      )
    ).toBe(true);
    expect(
      isRestartResourceProcessCommand(
        '/Applications/Aglit AI.app/Contents/Resources/bin/screen-capture-helper'
      )
    ).toBe(true);
  });

  it('preserves providers and tool resources by default in supervised generations', () => {
    process.env.AGLIT_SUPERVISED_GENERATION = '1';

    expect(shouldPreserveRestartResourcesOnAppRestart()).toBe(true);
    expect(
      isPreservedRestartResourceProcessCommand(
        '/Applications/Aglit AI.app/Contents/Resources/node_modules/.bin/codex'
      )
    ).toBe(true);
    expect(isPreservedRestartResourceProcessCommand('/tmp/standalone/mcp-stdio-server.js')).toBe(
      true
    );
    expect(
      isPreservedRestartResourceProcessCommand(
        '/Users/admin/Library/Application Support/Aglit AI/chrome-extension/chrome-native-host.js'
      )
    ).toBe(true);
  });

  it('allows explicit restart resource preservation opt-out', () => {
    process.env.AGLIT_SUPERVISED_GENERATION = '1';
    process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART = '0';

    expect(shouldPreserveRestartResourcesOnAppRestart()).toBe(false);
    expect(isPreservedRestartResourceProcessCommand('/tmp/standalone/mcp-stdio-server.js')).toBe(
      false
    );
  });

  it('keeps backward provider preservation env names working for restart resources', () => {
    process.env.AGLIT_PRESERVE_PROVIDERS_ON_APP_RESTART = '1';

    expect(shouldPreserveRestartResourcesOnAppRestart()).toBe(true);
    expect(
      isPreservedRestartResourceProcessCommand(
        '/Users/admin/Library/Application Support/Aglit AI/chrome-extension/chrome-native-host.js'
      )
    ).toBe(true);
  });

  it('keeps bridge resources alive during updates while a provider process is still running', () => {
    const staleCandidates = selectStaleBridgeResourcePids([
      {
        pid: 101,
        stat: 'S',
        command:
          '/Applications/Aglit AI.app/Contents/Resources/node_modules/.bin/codex --session-id session-a',
      },
      {
        pid: 102,
        stat: 'S',
        command: '/Applications/Aglit AI.app/Contents/Resources/standalone/mcp-stdio-server.js',
      },
      {
        pid: 103,
        stat: 'S',
        command:
          '/Users/admin/Library/Application Support/Aglit AI/chrome-extension/chrome-native-host.js',
      },
    ]);

    expect(staleCandidates).toEqual([]);
  });

  it('selects only bridge resources for cleanup after provider sessions are complete', () => {
    const staleCandidates = selectStaleBridgeResourcePids([
      {
        pid: 201,
        stat: 'S',
        command: '/Applications/Aglit AI.app/Contents/Resources/standalone/mcp-stdio-server.js',
      },
      {
        pid: 202,
        stat: 'S',
        command:
          '/Users/admin/Library/Application Support/Aglit AI/chrome-extension/chrome-native-host.js',
      },
      {
        pid: 203,
        stat: 'Z',
        command: '/Applications/Aglit AI.app/Contents/Resources/bin/screen-capture-helper',
      },
      {
        pid: 204,
        stat: 'S',
        command: '/Applications/Aglit AI.app/Contents/MacOS/Aglit AI --aglit-managed-start-hidden',
      },
    ]);

    expect(staleCandidates).toEqual([201, 202]);
  });
});
