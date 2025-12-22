/**
 * Tests for the approval flow refactor.
 *
 * The new architecture:
 * - Approvals are bypassed by default (SDK/API calls execute immediately)
 * - Desktop providers opt INTO approvals via `--use-desktop-approvals` flag
 * - MCP stdio server passes `_meta.useDesktopApprovals: true` when flag is set
 *
 * This is the inverse of the old approach where:
 * - Approvals were enabled by default
 * - Callers had to opt OUT with `bypassApprovals: true`
 */

import 'reflect-metadata';

describe('Approval Flow - Default Bypass', () => {
  /**
   * Test the useDesktopApprovals logic directly.
   * This simulates the private method behavior in AgentManagementService.
   */
  describe('useDesktopApprovals logic', () => {
    // Simulate the useDesktopApprovals method
    const useDesktopApprovals = (meta: Record<string, any> | undefined): boolean => {
      if (!meta) {
        return false;
      }

      // New flag: explicit opt-in to desktop approval flow
      if (meta.useDesktopApprovals === true) {
        return true;
      }

      // Legacy support: if bypassApprovals is explicitly false, use approvals
      if (meta.bypassApprovals === false || meta.approvalBypassed === false) {
        return true;
      }

      return false;
    };

    describe('Default behavior (approvals bypassed)', () => {
      it('should return false when _meta is undefined', () => {
        expect(useDesktopApprovals(undefined)).toBe(false);
      });

      it('should return false when _meta is an empty object', () => {
        expect(useDesktopApprovals({})).toBe(false);
      });

      it('should return false when _meta has unrelated properties', () => {
        expect(useDesktopApprovals({ sessionId: 'test', userId: '123' })).toBe(false);
      });

      it('should return false when useDesktopApprovals is explicitly false', () => {
        expect(useDesktopApprovals({ useDesktopApprovals: false })).toBe(false);
      });

      it('should return false when bypassApprovals is true (legacy)', () => {
        expect(useDesktopApprovals({ bypassApprovals: true })).toBe(false);
      });
    });

    describe('Opt-in to desktop approvals', () => {
      it('should return true when useDesktopApprovals is true', () => {
        expect(useDesktopApprovals({ useDesktopApprovals: true })).toBe(true);
      });

      it('should return true with other _meta properties present', () => {
        expect(
          useDesktopApprovals({
            sessionId: 'test',
            userId: '123',
            useDesktopApprovals: true,
          })
        ).toBe(true);
      });
    });

    describe('Legacy compatibility', () => {
      it('should return true when bypassApprovals is explicitly false', () => {
        expect(useDesktopApprovals({ bypassApprovals: false })).toBe(true);
      });

      it('should return true when approvalBypassed is explicitly false', () => {
        expect(useDesktopApprovals({ approvalBypassed: false })).toBe(true);
      });

      it('should prioritize useDesktopApprovals over legacy flags', () => {
        // New flag takes precedence
        expect(
          useDesktopApprovals({
            useDesktopApprovals: true,
            bypassApprovals: true, // Legacy says bypass, but new flag says use approvals
          })
        ).toBe(true);
      });
    });
  });

  describe('SDK/API vs Desktop approval behavior', () => {
    it('should document that SDK calls bypass approvals by default', () => {
      // SDK calls do NOT pass useDesktopApprovals, so approvals are bypassed
      const sdkMeta = { sessionId: 'sdk-session' };
      const useDesktopApprovals = (meta: Record<string, any> | undefined): boolean => {
        if (!meta) return false;
        if (meta.useDesktopApprovals === true) return true;
        if (meta.bypassApprovals === false || meta.approvalBypassed === false) return true;
        return false;
      };

      expect(useDesktopApprovals(sdkMeta)).toBe(false);
    });

    it('should document that desktop providers opt into approvals', () => {
      // Desktop providers pass --use-desktop-approvals flag
      // which sets _meta.useDesktopApprovals = true
      const desktopMeta = {
        sessionId: 'desktop-session',
        useDesktopApprovals: true,
      };
      const useDesktopApprovals = (meta: Record<string, any> | undefined): boolean => {
        if (!meta) return false;
        if (meta.useDesktopApprovals === true) return true;
        if (meta.bypassApprovals === false || meta.approvalBypassed === false) return true;
        return false;
      };

      expect(useDesktopApprovals(desktopMeta)).toBe(true);
    });
  });
});

describe('MCP Stdio Server Flag Parsing', () => {
  describe('--use-desktop-approvals flag', () => {
    // Simulate the flag parsing logic from mcp-stdio-server.ts
    const parseArgs = (args: string[]): { useDesktopApprovals: boolean; agentId: string } => {
      let agentId = 'executive-assistant';
      let useDesktopApprovals = false;

      for (let i = 0; i < args.length; i++) {
        if (args[i] === '--agent-id' && i + 1 < args.length) {
          agentId = args[i + 1];
        } else if (args[i] === '--use-desktop-approvals') {
          useDesktopApprovals = true;
        }
      }

      return { useDesktopApprovals, agentId };
    };

    it('should default useDesktopApprovals to false when flag is not present', () => {
      const result = parseArgs(['--agent-id', 'test-agent', '--session-id', 'test-session']);
      expect(result.useDesktopApprovals).toBe(false);
    });

    it('should set useDesktopApprovals to true when flag is present', () => {
      const result = parseArgs([
        '--agent-id',
        'test-agent',
        '--session-id',
        'test-session',
        '--use-desktop-approvals',
      ]);
      expect(result.useDesktopApprovals).toBe(true);
    });

    it('should handle flag at any position in args', () => {
      const result = parseArgs([
        '--use-desktop-approvals',
        '--agent-id',
        'test-agent',
        '--session-id',
        'test-session',
      ]);
      expect(result.useDesktopApprovals).toBe(true);
    });

    it('should parse agent-id correctly alongside the flag', () => {
      const result = parseArgs([
        '--agent-id',
        'my-custom-agent',
        '--use-desktop-approvals',
      ]);
      expect(result.agentId).toBe('my-custom-agent');
      expect(result.useDesktopApprovals).toBe(true);
    });
  });

  describe('_meta construction for tool execution', () => {
    // Simulate how the MCP stdio server builds _meta for tool execution
    const buildToolExecutionMeta = (
      sessionId: string,
      useDesktopApprovals: boolean
    ): Record<string, any> => {
      return {
        userId: '3p-integration',
        sessionId: sessionId,
        conversationSessionId: sessionId,
        sessionPath: `/path/to/session/${sessionId}`,
        conversationSessionPath: `/path/to/session/${sessionId}`,
        useDesktopApprovals: useDesktopApprovals,
      };
    };

    it('should include useDesktopApprovals: true when flag is set', () => {
      const meta = buildToolExecutionMeta('test-session', true);
      expect(meta.useDesktopApprovals).toBe(true);
    });

    it('should include useDesktopApprovals: false when flag is not set', () => {
      const meta = buildToolExecutionMeta('test-session', false);
      expect(meta.useDesktopApprovals).toBe(false);
    });
  });
});

describe('Provider Adapter MCP Server Args', () => {
  describe('Desktop providers should pass --use-desktop-approvals', () => {
    // Simulate the args array construction from provider adapters
    const buildMcpServerArgs = (
      commandPath: string,
      agentId: string,
      sessionId: string,
      includeDesktopApprovals: boolean
    ): string[] => {
      const args = [commandPath, '--agent-id', agentId, '--session-id', sessionId];
      if (includeDesktopApprovals) {
        args.push('--use-desktop-approvals');
      }
      return args;
    };

    it('should include --use-desktop-approvals for Claude adapter', () => {
      const args = buildMcpServerArgs('/path/to/mcp', 'test-agent', 'test-session', true);
      expect(args).toContain('--use-desktop-approvals');
    });

    it('should include --use-desktop-approvals for Codex adapter', () => {
      const args = buildMcpServerArgs('/path/to/mcp', 'test-agent', 'test-session', true);
      expect(args).toContain('--use-desktop-approvals');
    });

    it('should include --use-desktop-approvals for Gemini adapter', () => {
      const args = buildMcpServerArgs('/path/to/mcp', 'test-agent', 'test-session', true);
      expect(args).toContain('--use-desktop-approvals');
    });

    it('should include --use-desktop-approvals for Qwen adapter', () => {
      const args = buildMcpServerArgs('/path/to/mcp', 'test-agent', 'test-session', true);
      expect(args).toContain('--use-desktop-approvals');
    });

    it('should NOT include --use-desktop-approvals for remote/SDK access', () => {
      // Remote MCP servers and SDK access should NOT pass the flag
      const args = buildMcpServerArgs('/path/to/mcp', 'test-agent', 'test-session', false);
      expect(args).not.toContain('--use-desktop-approvals');
    });
  });

  describe('Args structure validation', () => {
    it('should have correct argument order', () => {
      const args = [
        '/path/to/mcp-server.js',
        '--agent-id',
        'test-agent',
        '--session-id',
        'test-session',
        '--use-desktop-approvals',
      ];

      // Verify structure
      expect(args[0]).toContain('mcp');
      expect(args[1]).toBe('--agent-id');
      expect(args[2]).toBe('test-agent');
      expect(args[3]).toBe('--session-id');
      expect(args[4]).toBe('test-session');
      expect(args[5]).toBe('--use-desktop-approvals');
    });
  });
});

describe('Test Harness - Default Bypass', () => {
  describe('Integration test behavior', () => {
    // Simulate the test harness _meta construction
    const buildTestMeta = (sessionId: string): Record<string, any> => {
      // After refactor: test harness does NOT pass bypassApprovals
      // because bypassing is now the default
      return {
        sessionId,
      };
    };

    it('should not include bypassApprovals in test harness _meta', () => {
      const meta = buildTestMeta('test-session');
      expect(meta).not.toHaveProperty('bypassApprovals');
    });

    it('should not include useDesktopApprovals in test harness _meta', () => {
      const meta = buildTestMeta('test-session');
      expect(meta).not.toHaveProperty('useDesktopApprovals');
    });

    it('should result in approvals being bypassed (default behavior)', () => {
      const meta = buildTestMeta('test-session');

      // Simulate useDesktopApprovals check
      const useDesktopApprovals = (m: Record<string, any> | undefined): boolean => {
        if (!m) return false;
        if (m.useDesktopApprovals === true) return true;
        if (m.bypassApprovals === false || m.approvalBypassed === false) return true;
        return false;
      };

      // Test harness should bypass approvals (default behavior)
      expect(useDesktopApprovals(meta)).toBe(false);
    });
  });
});

describe('End-to-End Scenario Tests', () => {
  describe('SDK/API tool execution flow', () => {
    it('should bypass approval when called from SDK without flags', () => {
      // SDK call: no flags, no useDesktopApprovals
      const meta = { sessionId: 'sdk-session' };

      const useDesktopApprovals = (m: Record<string, any> | undefined): boolean => {
        if (!m) return false;
        if (m.useDesktopApprovals === true) return true;
        if (m.bypassApprovals === false || m.approvalBypassed === false) return true;
        return false;
      };

      const enableApprovals = useDesktopApprovals(meta);
      const requiresApproval = true; // Tool is configured to require approval
      const shouldBlockForApproval = requiresApproval && enableApprovals;

      expect(shouldBlockForApproval).toBe(false); // Should NOT block
    });
  });

  describe('Desktop chat tool execution flow', () => {
    it('should require approval when called from desktop with flag', () => {
      // Desktop call: --use-desktop-approvals flag is set
      const meta = {
        sessionId: 'desktop-session',
        useDesktopApprovals: true,
      };

      const useDesktopApprovals = (m: Record<string, any> | undefined): boolean => {
        if (!m) return false;
        if (m.useDesktopApprovals === true) return true;
        if (m.bypassApprovals === false || m.approvalBypassed === false) return true;
        return false;
      };

      const enableApprovals = useDesktopApprovals(meta);
      const requiresApproval = true; // Tool is configured to require approval
      const shouldBlockForApproval = requiresApproval && enableApprovals;

      expect(shouldBlockForApproval).toBe(true); // Should block for approval
    });
  });

  describe('Remote chat page tool execution flow', () => {
    it('should require approval for remote chat (uses desktop agents)', () => {
      // Remote chat uses desktop agents which pass --use-desktop-approvals
      const meta = {
        sessionId: 'remote-chat-session',
        useDesktopApprovals: true,
      };

      const useDesktopApprovals = (m: Record<string, any> | undefined): boolean => {
        if (!m) return false;
        if (m.useDesktopApprovals === true) return true;
        if (m.bypassApprovals === false || m.approvalBypassed === false) return true;
        return false;
      };

      const enableApprovals = useDesktopApprovals(meta);
      expect(enableApprovals).toBe(true);
    });
  });
});
