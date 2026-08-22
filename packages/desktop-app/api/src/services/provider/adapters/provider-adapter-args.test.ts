/// <reference types="jest" />
/**
 * provider-adapter-args.test.ts
 *
 * Tests that verify provider adapters pass the correct --use-desktop-approvals flag.
 *
 * These tests read the actual adapter source files to verify the MCP server
 * args include the flag. This is a static verification to catch regressions.
 */

import * as fs from 'fs';
import * as path from 'path';

// Find the project root by looking for package.json
const findProjectRoot = (): string => {
  let dir = __dirname;
  while (dir !== '/') {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
      if (pkg.name === '@aglit-ai/desktop-app') {
        return dir;
      }
    }
    dir = path.dirname(dir);
  }
  // Fallback: assume we're in packages/desktop-app/api/src/services/provider/adapters
  return path.resolve(__dirname, '../../../../../../');
};

const projectRoot = findProjectRoot();

describe('Provider Adapter Args Verification', () => {
  const adaptersDir = path.join(projectRoot, 'api/src/services/provider/adapters');

  describe('Claude Adapter', () => {
    const adapterPath = path.join(adaptersDir, 'claude-adapter.ts');

    it('should include --use-desktop-approvals in MCP server args', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      // Check that the MCP server config includes the flag
      expect(content).toContain("'--use-desktop-approvals'");
    });

    it('should NOT include deprecated --bypass-approvals flag', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      expect(content).not.toContain("'--bypass-approvals'");
      expect(content).not.toContain('"--bypass-approvals"');
    });
  });

  describe('Codex Adapter', () => {
    const adapterPath = path.join(adaptersDir, 'codex-adapter.ts');

    it('should include --use-desktop-approvals in MCP server args', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      // Codex uses TOML format with escaped strings
      expect(content).toContain('"--use-desktop-approvals"');
    });

    it('should NOT include deprecated --bypass-approvals flag', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      expect(content).not.toContain('"--bypass-approvals"');
    });

    it('should seed session auth from app-managed Codex config first', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      expect(content).toContain('PathManager.getCodexConfigDir()');
      expect(content).toContain('seedSourceDirs');
    });
  });

  describe('Gemini Adapter', () => {
    const adapterPath = path.join(adaptersDir, 'gemini-adapter.ts');

    it('should include --use-desktop-approvals in MCP server args', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      // Check that the MCP server config includes the flag
      expect(content).toContain("'--use-desktop-approvals'");
    });

    it('should NOT include deprecated --bypass-approvals flag', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      expect(content).not.toContain("'--bypass-approvals'");
      expect(content).not.toContain('"--bypass-approvals"');
    });
  });

  describe('Qwen Adapter', () => {
    const adapterPath = path.join(adaptersDir, 'qwen-adapter.ts');

    it('should include --use-desktop-approvals in MCP server args', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      // Check that the MCP server config includes the flag
      expect(content).toContain("'--use-desktop-approvals'");
    });

    it('should NOT include deprecated --bypass-approvals flag', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      expect(content).not.toContain("'--bypass-approvals'");
      expect(content).not.toContain('"--bypass-approvals"');
    });
  });

  describe('Grok Adapter', () => {
    const adapterPath = path.join(adaptersDir, 'grok-adapter.ts');

    it('should include --use-desktop-approvals in MCP server args', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      expect(content).toContain('"--use-desktop-approvals"');
    });

    it('should NOT include deprecated --bypass-approvals flag', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      expect(content).not.toContain('"--bypass-approvals"');
    });
  });

  describe('Copilot Adapter', () => {
    const adapterPath = path.join(adaptersDir, 'copilot-adapter.ts');

    it('should include --use-desktop-approvals in MCP server args', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      expect(content).toContain("'--use-desktop-approvals'");
    });

    it('should inject additional MCP config for Copilot CLI', () => {
      const content = fs.readFileSync(adapterPath, 'utf-8');

      expect(content).toContain('--additional-mcp-config');
      expect(content).toContain('aglit-mcp.json');
    });
  });
});

describe('MCP Stdio Server Flag Verification', () => {
  const mcpServerPath = path.join(projectRoot, 'api/src/standalone/mcp-stdio-server.ts');

  it('should parse --use-desktop-approvals flag', () => {
    const content = fs.readFileSync(mcpServerPath, 'utf-8');

    expect(content).toContain("'--use-desktop-approvals'");
    expect(content).toContain('useDesktopApprovals');
  });

  it('should NOT parse deprecated --bypass-approvals flag', () => {
    const content = fs.readFileSync(mcpServerPath, 'utf-8');

    expect(content).not.toContain("'--bypass-approvals'");
  });

  it('should pass useDesktopApprovals in _meta object', () => {
    const content = fs.readFileSync(mcpServerPath, 'utf-8');

    // Check that _meta includes useDesktopApprovals
    expect(content).toMatch(/useDesktopApprovals:\s*useDesktopApprovals/);
  });
});

describe('Test Harness Verification', () => {
  const harnessPath = path.join(projectRoot, '..', 'testing', 'src', 'tool-test-harness.ts');

  it('should exist', () => {
    expect(fs.existsSync(harnessPath)).toBe(true);
  });

  it('should NOT include bypassApprovals in _meta', () => {
    const content = fs.readFileSync(harnessPath, 'utf-8');

    // After refactor, test harness should not set bypassApprovals
    // because bypassing is now the default
    expect(content).not.toMatch(/bypassApprovals:\s*true/);
  });

  it('should NOT require useDesktopApprovals for tests', () => {
    const content = fs.readFileSync(harnessPath, 'utf-8');

    // Test harness should not set useDesktopApprovals because
    // tests should bypass approvals (default behavior)
    expect(content).not.toMatch(/useDesktopApprovals:\s*true/);
  });
});

describe('Agent Management Service Verification', () => {
  const servicePath = path.join(projectRoot, 'api/src/services/agent/agent-management-service.ts');

  it('should have useDesktopApprovals method', () => {
    const content = fs.readFileSync(servicePath, 'utf-8');

    expect(content).toContain('useDesktopApprovals');
    expect(content).toMatch(/private\s+useDesktopApprovals/);
  });

  it('should check for useDesktopApprovals in _meta', () => {
    const content = fs.readFileSync(servicePath, 'utf-8');

    // Check that the method checks for the new flag
    expect(content).toMatch(/meta\.useDesktopApprovals\s*===\s*true/);
  });

  it('should NOT have legacy bypassApprovals support', () => {
    const content = fs.readFileSync(servicePath, 'utf-8');

    // Legacy support has been removed
    expect(content).not.toContain('meta.bypassApprovals === false');
    expect(content).not.toContain('meta.approvalBypassed === false');
  });

  it('should default to bypassing approvals', () => {
    const content = fs.readFileSync(servicePath, 'utf-8');

    // Check that the method returns false by default (bypass approvals)
    expect(content).toMatch(/if\s*\(\s*!meta\s*\)\s*{\s*return\s+false/);
  });
});
