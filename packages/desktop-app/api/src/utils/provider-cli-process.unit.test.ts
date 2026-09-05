/// <reference types="jest" />
/** @jest-environment node */

import { isProviderCliCommand } from './provider-cli-process';

describe('isProviderCliCommand', () => {
  it('matches the Grok and Codex executables, not arguments that mention them', () => {
    expect(isProviderCliCommand('/Users/admin/.grok/bin/grok --prompt hello')).toBe(true);
    expect(
      isProviderCliCommand(
        '/Applications/Aglit AI.app/Contents/Resources/node_modules/.bin/codex exec resume'
      )
    ).toBe(true);
    expect(
      isProviderCliCommand('node /opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js')
    ).toBe(true);
    expect(isProviderCliCommand('/usr/bin/rg grok --prompt')).toBe(false);
    expect(isProviderCliCommand('/bin/zsh -c grok --help')).toBe(false);
  });
});
