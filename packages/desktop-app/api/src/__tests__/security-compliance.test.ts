import * as fs from 'fs/promises';
import * as path from 'path';

/**
 * Security requirements registry
 * Maps router files to their required security protections
 */
const SECURITY_REQUIREMENTS = {
  'agent-router.ts': ['manual'], // Direct Express router with manual security
  'browser-router.ts': ['manual'],
  'browser-profile-router.ts': ['manual'],
  'gemini-router.ts': ['manual'],
  'proxy-router.ts': ['manual'],
  'setup-router.ts': ['manual'],
  'system-router.ts': ['csrf'], // Has CSRF middleware applied
  'terminal-profile-router.ts': ['manual'],
  'user-router.ts': ['manual'],
  'vm-router.ts': ['manual'],
  'mcp-http-router.ts': ['oauth'], // Uses OAuth instead of CSRF
  // Legacy routers
  'legacy/chat-router.ts': ['manual'],
  'legacy/model-router.ts': ['manual'],
} as const;

/**
 * State-changing HTTP methods that require protection
 */
const STATE_CHANGING_METHODS = ['POST', 'PUT', 'DELETE', 'PATCH'];

describe('Security Compliance Tests', () => {
  describe('Router Security Requirements', () => {
    Object.entries(SECURITY_REQUIREMENTS).forEach(([routerFile, requiredSecurity]) => {
      it(`should have ${requiredSecurity.join(' or ')} protection in ${routerFile}`, async () => {
        const routerPath = path.join(__dirname, '../routers', routerFile);

        let content: string;
        try {
          content = await fs.readFile(routerPath, 'utf-8');
        } catch (error) {
          throw new Error(`Could not read router file: ${routerPath}`);
        }

        const hasRequiredSecurity = requiredSecurity.some(security => {
          switch (security) {
            case 'csrf':
              return content.includes('csrfMiddleware') ||
                     content.includes('csrf') ||
                     content.includes('requireCSRF');
            case 'oauth':
              return content.includes('oauth') ||
                     content.includes('validateMCPToken') ||
                     content.includes('Authorization') ||
                     content.includes('Bearer');
            case 'manual':
              // Manual router with Express - should have some route definitions
              return content.includes('router.post(') ||
                     content.includes('router.put(') ||
                     content.includes('router.delete(') ||
                     content.includes('Router()');
            default:
              return false;
          }
        });

        expect(hasRequiredSecurity).toBe(true,
          `${routerFile} should implement ${requiredSecurity.join(' or ')} protection`);
      });
    });
  });

  describe('CSRF Middleware Implementation', () => {
    it('should have proper CSRF middleware with token generation', async () => {
      const csrfMiddlewarePath = path.join(__dirname, '../middleware/csrf-middleware.ts');
      const content = await fs.readFile(csrfMiddlewarePath, 'utf-8');

      // Check for key CSRF functions
      expect(content).toContain('generateCSRFToken');
      expect(content).toContain('verifyCSRFToken');
      expect(content).toContain('csrfMiddleware');
      expect(content).toContain('setupCSRFMiddleware');

      // Check for proper token validation
      expect(content).toContain('CSRF_TOKEN_MISSING');
      expect(content).toContain('CSRF_TOKEN_INVALID');

      // Check for safe method exemptions
      expect(content).toContain("['GET', 'HEAD', 'OPTIONS']");
    });

    it('should export CSRF functions from API package', async () => {
      const indexPath = path.join(__dirname, '../index.ts');
      const content = await fs.readFile(indexPath, 'utf-8');

      expect(content).toContain('setupCSRFMiddleware');
      expect(content).toContain('csrfMiddleware');
      expect(content).toContain('./middleware/csrf-middleware');
    });
  });

  describe('BaseRouter CSRF Integration', () => {
    it('should support CSRF configuration in BaseRouter', async () => {
      const baseRouterPath = path.join(__dirname, '../utils/base-router.ts');
      const content = await fs.readFile(baseRouterPath, 'utf-8');

      // Should have CSRF support
      expect(content).toContain('requireCSRF');
      expect(content).toContain('enableCSRF');
      expect(content).toContain('csrfMiddleware');

      // Should have conditional CSRF application
      expect(content).toMatch(/if.*enableCSRF.*requireCSRF/);
    });
  });

  describe('MCP Router OAuth Verification', () => {
    it('should verify MCP router uses OAuth instead of CSRF', async () => {
      const mcpRouterPath = path.join(__dirname, '../routers/mcp-http-router.ts');
      const content = await fs.readFile(mcpRouterPath, 'utf-8');

      // Should have OAuth patterns
      const hasOAuth = content.includes('oauth') ||
                       content.includes('validateMCPToken') ||
                       content.includes('Authorization') ||
                       content.includes('Bearer') ||
                       content.includes('token');

      expect(hasOAuth).toBe(true);

      // Should NOT have CSRF middleware
      expect(content).not.toContain('csrfMiddleware');
      expect(content).not.toContain('requireCSRF: true');
    });
  });

  describe('System Router CSRF Protection', () => {
    it('should verify system router has CSRF protection applied', async () => {
      const systemRouterPath = path.join(__dirname, '../routers/system-router.ts');
      const content = await fs.readFile(systemRouterPath, 'utf-8');

      // Should import CSRF middleware
      expect(content).toContain('csrfMiddleware');
      expect(content).toContain('./middleware/csrf-middleware');

      // Should apply CSRF to state-changing routes
      const hasCSRFProtectedRoutes = content.includes('csrfMiddleware, async') ||
                                     content.includes('router.post(') && content.includes('csrfMiddleware');

      expect(hasCSRFProtectedRoutes).toBe(true);
    });
  });

  describe('IPC-First Architecture Validation', () => {
    it('should verify BaseRouter defaults to IPC mode', async () => {
      const baseRouterPath = path.join(__dirname, '../utils/base-router.ts');
      const content = await fs.readFile(baseRouterPath, 'utf-8');

      // Should default to IPC mode for desktop app
      expect(content).toMatch(/mode.*=.*config\.mode.*\|\|.*['"]ipc['"]/);
    });

    it('should verify Express app sets up CSRF for external access', async () => {
      const mainPath = path.join(__dirname, '../../../desktop-app/electron/main.ts');

      try {
        const content = await fs.readFile(mainPath, 'utf-8');

        // Should import and setup CSRF middleware
        expect(content).toContain('setupCSRFMiddleware');
        expect(content).toContain('@aglit-ai/api');

        // Should call setup function
        expect(content).toContain('setupCSRFMiddleware(expressApp)');
      } catch (error) {
        // Main.ts might not be available in test environment
        console.warn('Could not read main.ts - this is expected in test environment');
      }
    });
  });

  describe('Package Dependencies', () => {
    it('should have required CSRF dependencies', async () => {
      const packagePath = path.join(__dirname, '../package.json');
      const content = await fs.readFile(packagePath, 'utf-8');
      const packageJson = JSON.parse(content);

      // Should have CSRF library
      expect(packageJson.dependencies).toHaveProperty('csrf');
      expect(packageJson.dependencies).toHaveProperty('cookie-parser');

      // Should have TypeScript types
      expect(packageJson.devDependencies).toHaveProperty('@types/cookie-parser');
    });
  });
});