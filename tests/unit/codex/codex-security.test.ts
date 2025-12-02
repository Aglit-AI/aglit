/**
 * Unit tests for Codex Security Framework
 */

import { describe, it, expect, jest } from '@jest/globals';
import {
  CodexSecurityValidator,
  DEFAULT_CODEX_SECURITY,
  WEB_DEV_SECURITY,
  RESTRICTED_CODEX_SECURITY,
  SECURITY_PRESETS
} from '../../../packages/desktop-app/electron/tools/providers/codex/utils/security';

describe('Codex Security Framework', () => {
  describe('Security Presets', () => {
    it('should provide default security settings', () => {
      expect(DEFAULT_CODEX_SECURITY).toBeDefined();
      expect(DEFAULT_CODEX_SECURITY.allowedCommands).toContain('npm');
      expect(DEFAULT_CODEX_SECURITY.allowedCommands).toContain('git');
      expect(DEFAULT_CODEX_SECURITY.restrictedDirectories).toContain('/etc');
      expect(DEFAULT_CODEX_SECURITY.timeout).toBe(300);
      expect(DEFAULT_CODEX_SECURITY.allowFileOperations).toBe(true);
    });

    it('should provide web development security settings', () => {
      expect(WEB_DEV_SECURITY).toBeDefined();
      expect(WEB_DEV_SECURITY.allowedCommands).toContain('node');
      expect(WEB_DEV_SECURITY.allowedCommands).toContain('webpack');
      expect(WEB_DEV_SECURITY.allowNetworkAccess).toBe(true);
      expect(WEB_DEV_SECURITY.timeout).toBe(600);
    });

    it('should provide restricted security settings', () => {
      expect(RESTRICTED_CODEX_SECURITY).toBeDefined();
      expect(RESTRICTED_CODEX_SECURITY.allowFileOperations).toBe(false);
      expect(RESTRICTED_CODEX_SECURITY.allowGitOperations).toBe(false);
      expect(RESTRICTED_CODEX_SECURITY.allowNetworkAccess).toBe(false);
      expect(RESTRICTED_CODEX_SECURITY.timeout).toBe(120);
    });

    it('should include all presets in SECURITY_PRESETS', () => {
      expect(SECURITY_PRESETS.default).toBe(DEFAULT_CODEX_SECURITY);
      expect(SECURITY_PRESETS.webdev).toBe(WEB_DEV_SECURITY);
      expect(SECURITY_PRESETS.restricted).toBe(RESTRICTED_CODEX_SECURITY);
    });
  });

  describe('CodexSecurityValidator', () => {
    describe('validateCommand', () => {
      it('should validate allowed commands', () => {
        const isValid = CodexSecurityValidator.validateCommand('npm install', DEFAULT_CODEX_SECURITY);
        expect(isValid).toBe(true);
      });

      it('should reject disallowed commands', () => {
        const isValid = CodexSecurityValidator.validateCommand('malicious-command', DEFAULT_CODEX_SECURITY);
        expect(isValid).toBe(false);
      });

      it('should handle wildcard patterns', () => {
        const settings = {
          ...DEFAULT_CODEX_SECURITY,
          allowedCommands: ['test*', 'build*']
        };

        expect(CodexSecurityValidator.validateCommand('test', settings)).toBe(true);
        expect(CodexSecurityValidator.validateCommand('test-runner', settings)).toBe(true);
        expect(CodexSecurityValidator.validateCommand('build', settings)).toBe(true);
        expect(CodexSecurityValidator.validateCommand('build-prod', settings)).toBe(true);
        expect(CodexSecurityValidator.validateCommand('wget', settings)).toBe(false);
      });

      it('should handle commands with paths', () => {
        const isValid = CodexSecurityValidator.validateCommand('/usr/bin/npm install', DEFAULT_CODEX_SECURITY);
        expect(isValid).toBe(true);
      });
    });

    describe('validateDirectory', () => {
      it('should allow access to unrestricted directories', () => {
        const isValid = CodexSecurityValidator.validateDirectory('/home/user/project', DEFAULT_CODEX_SECURITY);
        expect(isValid).toBe(true);
      });

      it('should block access to restricted directories', () => {
        const isValid = CodexSecurityValidator.validateDirectory('/etc/passwd', DEFAULT_CODEX_SECURITY);
        expect(isValid).toBe(false);
      });

      it('should block subdirectories of restricted paths', () => {
        const isValid = CodexSecurityValidator.validateDirectory('/etc/nginx/nginx.conf', DEFAULT_CODEX_SECURITY);
        expect(isValid).toBe(false);
      });
    });

    describe('sanitizeCommand', () => {
      it('should remove dangerous shell metacharacters', () => {
        const dangerous = 'npm install; rm -rf /';
        const sanitized = CodexSecurityValidator.sanitizeCommand(dangerous);
        expect(sanitized).toBe('npm install rm -rf /');
      });

      it('should normalize whitespace', () => {
        const command = 'npm   install    package';
        const sanitized = CodexSecurityValidator.sanitizeCommand(command);
        expect(sanitized).toBe('npm install package');
      });

      it('should remove backticks and command substitution', () => {
        const dangerous = 'npm install `malicious-command`';
        const sanitized = CodexSecurityValidator.sanitizeCommand(dangerous);
        expect(sanitized).toBe('npm install malicious-command');
      });
    });

    describe('buildCliFlags', () => {
      it('should build CLI flags from security settings', () => {
        const flags = CodexSecurityValidator.buildCliFlags(DEFAULT_CODEX_SECURITY);

        expect(flags).toContain('--scope');
        expect(flags).toContain('project');
        expect(flags).toContain('--timeout');
        expect(flags).toContain('300');
      });

      it('should add file operation restrictions', () => {
        const restrictedSettings = {
          ...DEFAULT_CODEX_SECURITY,
          allowFileOperations: false
        };

        const flags = CodexSecurityValidator.buildCliFlags(restrictedSettings);
        expect(flags).toContain('--no-file-ops');
      });

      it('should add git operation restrictions', () => {
        const restrictedSettings = {
          ...DEFAULT_CODEX_SECURITY,
          allowGitOperations: false
        };

        const flags = CodexSecurityValidator.buildCliFlags(restrictedSettings);
        expect(flags).toContain('--no-git');
      });

      it('should add network restrictions', () => {
        const restrictedSettings = {
          ...DEFAULT_CODEX_SECURITY,
          allowNetworkAccess: false
        };

        const flags = CodexSecurityValidator.buildCliFlags(restrictedSettings);
        expect(flags).toContain('--no-network');
      });

      it('should include additional flags', () => {
        const additionalFlags = ['--verbose', '--debug'];
        const flags = CodexSecurityValidator.buildCliFlags(DEFAULT_CODEX_SECURITY, additionalFlags);

        expect(flags).toContain('--verbose');
        expect(flags).toContain('--debug');
      });
    });

    describe('expandEnvironmentVariables', () => {
      const originalEnv = process.env;

      beforeEach(() => {
        process.env = { ...originalEnv, TEST_VAR: 'test_value', HOME: '/home/user' };
      });

      afterEach(() => {
        process.env = originalEnv;
      });

      it('should expand ${VAR} format variables', () => {
        const flags = ['--dir', '${HOME}/projects'];
        const expanded = CodexSecurityValidator.expandEnvironmentVariables(flags);

        expect(expanded).toEqual(['--dir', '/home/user/projects']);
      });

      it('should expand $VAR format variables', () => {
        const flags = ['--config', '$HOME/.config'];
        const expanded = CodexSecurityValidator.expandEnvironmentVariables(flags);

        expect(expanded).toEqual(['--config', '/home/user/.config']);
      });

      it('should leave undefined variables unchanged', () => {
        const flags = ['--path', '$UNDEFINED_VAR/test'];
        const expanded = CodexSecurityValidator.expandEnvironmentVariables(flags);

        expect(expanded).toEqual(['--path', '$UNDEFINED_VAR/test']);
      });

      it('should handle mixed variable formats', () => {
        const flags = ['--dir', '${HOME}', '--var', '$TEST_VAR'];
        const expanded = CodexSecurityValidator.expandEnvironmentVariables(flags);

        expect(expanded).toEqual(['--dir', '/home/user', '--var', 'test_value']);
      });
    });
  });

  describe('Security Settings Validation', () => {
    it('should have required properties in all presets', () => {
      Object.values(SECURITY_PRESETS).forEach(preset => {
        expect(preset).toHaveProperty('cliFlags');
        expect(preset).toHaveProperty('timeout');
        expect(preset).toHaveProperty('allowedCommands');
        expect(preset).toHaveProperty('restrictedDirectories');
        expect(preset).toHaveProperty('allowFileOperations');
        expect(preset).toHaveProperty('allowGitOperations');
        expect(preset).toHaveProperty('allowNetworkAccess');

        expect(Array.isArray(preset.cliFlags)).toBe(true);
        expect(Array.isArray(preset.allowedCommands)).toBe(true);
        expect(Array.isArray(preset.restrictedDirectories)).toBe(true);
        expect(typeof preset.allowFileOperations).toBe('boolean');
        expect(typeof preset.allowGitOperations).toBe('boolean');
        expect(typeof preset.allowNetworkAccess).toBe('boolean');
      });
    });

    it('should have sensible timeout values', () => {
      expect(DEFAULT_CODEX_SECURITY.timeout).toBeGreaterThan(0);
      expect(WEB_DEV_SECURITY.timeout).toBeGreaterThan(DEFAULT_CODEX_SECURITY.timeout!);
      expect(RESTRICTED_CODEX_SECURITY.timeout).toBeLessThan(DEFAULT_CODEX_SECURITY.timeout!);
    });

    it('should have essential commands in allowed lists', () => {
      const essentialCommands = ['npm', 'git'];

      essentialCommands.forEach(cmd => {
        expect(DEFAULT_CODEX_SECURITY.allowedCommands).toContain(cmd);
        expect(WEB_DEV_SECURITY.allowedCommands).toContain(cmd);
      });
    });

    it('should have essential directories in restricted lists', () => {
      const criticalDirectories = ['/etc', '/usr', '/sys'];

      Object.values(SECURITY_PRESETS).forEach(preset => {
        criticalDirectories.forEach(dir => {
          expect(preset.restrictedDirectories).toContain(dir);
        });
      });
    });
  });
});
