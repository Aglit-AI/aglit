'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.TERMINAL_SECURITY_PRESETS = void 0;
exports.TERMINAL_SECURITY_PRESETS = [
  {
    name: 'Sandbox Strict',
    description: 'Restrict execution to the agent session with a limited command allowlist.',
    sandbox: {
      allowedReadDirectories: ['${session}'],
      allowedWriteDirectories: ['${session}'],
      allowedCommands: [
        'ls',
        'cat',
        'echo',
        'pwd',
        'cd',
        'mkdir',
        'rmdir',
        'cp',
        'mv',
        'grep',
        'find',
        'head',
        'tail',
        'wc',
      ],
    },
  },
  {
    name: 'Sandbox Moderate',
    description: 'Allow typical development commands inside the agent session plus /tmp.',
    sandbox: {
      allowedReadDirectories: ['${session}', '/tmp'],
      allowedWriteDirectories: ['${session}', '/tmp'],
      allowedCommands: [
        'ls',
        'cat',
        'echo',
        'pwd',
        'npm',
        'yarn',
        'pnpm',
        'bun',
        'git',
        'node',
        'grep',
        'find',
      ],
    },
  },
  {
    name: 'Sandbox Permissive',
    description:
      'Allow all commands but keep filesystem access scoped to the session and tmp directories.',
    sandbox: {
      allowedReadDirectories: ['${session}', '/tmp'],
      allowedWriteDirectories: ['${session}', '/tmp'],
    },
  },
];
