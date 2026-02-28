/// <reference types="jest" />

import { formatShellInvocation } from './terminal-shell-command';

describe('terminal-shell-command', () => {
  it('uses PowerShell-safe escaping for embedded quotes', () => {
    const command = formatShellInvocation(
      ['codex', '-c', 'model_reasoning_effort="medium"'],
      'powershell'
    );

    expect(command).toBe('& "codex" "-c" "model_reasoning_effort=`"medium`""');
  });
});
