import { describe, it, expect, beforeAll } from '@jest/globals';
import { InstallAppTool } from '../../packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/install-app';
import type { DesktopService } from '../../packages/desktop-app/api/src/services/tool/first-party-providers/desktop/desktop-service';
import * as fs from 'fs';
import * as os from 'os';
import {
  createDesktopServiceMock,
  type DesktopServiceMock,
} from '../utils/create-desktop-service-mock';

/**
 * E2E Integration Test for InstallAppTool
 *
 * This test performs a REAL installation of GIMP from a DMG file.
 *
 * Prerequisites:
 * - macOS system
 * - GIMP DMG file at ~/Downloads/gimp-3.0.6-arm64.dmg
 * - Sufficient permissions for automation
 *
 * To run this test:
 * npm test --workspace=@aglit-ai/desktop-app -- desktop-install-app-e2e.test.ts
 */
describe('InstallAppTool E2E Integration', () => {
  const dmgPath = `${os.homedir()}/Downloads/gimp-3.0.6-arm64.dmg`;
  const appPath = '/Applications/GIMP.app';
  let tool: InstallAppTool;
  let desktopServiceMock: DesktopServiceMock;

  beforeAll(() => {
    desktopServiceMock = createDesktopServiceMock();
    tool = new InstallAppTool(desktopServiceMock as unknown as DesktopService);
  });

  // Skip test if not on macOS
  const describeIfMacOS = process.platform === 'darwin' ? describe : describe.skip;

  describeIfMacOS('Real GIMP Installation', () => {
    // Skip if DMG doesn't exist
    const itIfDMGExists = fs.existsSync(dmgPath) ? it : it.skip;

    itIfDMGExists(
      'should install GIMP from DMG file',
      async () => {
        console.log('\n╔════════════════════════════════════════════════════════╗');
        console.log('║  E2E Test: Installing GIMP from Real DMG              ║');
        console.log('╚════════════════════════════════════════════════════════╝\n');

        // Check prerequisites
        console.log('📋 Prerequisites:');
        console.log(`  DMG Path: ${dmgPath}`);
        expect(fs.existsSync(dmgPath)).toBe(true);
        console.log('  ✅ DMG file exists\n');

        // Check current installation status
        const appExistsBefore = fs.existsSync(appPath);
        console.log('📦 Before Installation:');
        console.log(`  GIMP installed: ${appExistsBefore ? '✅ Yes' : '❌ No'}`);

        if (appExistsBefore) {
          const statsBefore = fs.statSync(appPath);
          console.log(`  Current installation: ${statsBefore.mtime.toLocaleString()}`);
        }
        console.log('');

        // Execute installation
        console.log('🚀 Starting installation...\n');
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

        const startTime = Date.now();

        const result = await tool.execute({
          dmgPath: '~/Downloads/gimp-3.0.6-arm64.dmg'
        });

        const duration = ((Date.now() - startTime) / 1000).toFixed(2);

        console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

        // Assert result is successful
        expect(result.isError).toBe(false);

        // Check result content
        expect(result.content).toBeDefined();
        expect(result.content.length).toBeGreaterThan(0);
        expect(result.content[0].text).toContain('Successfully installed');
        expect(result.content[0].text).toContain('GIMP.app');
        expect(result.content[0].text).toContain('/Applications');

        // Check metadata (data is wrapped in _meta.data)
        expect(result._meta).toBeDefined();
        const meta = (result._meta as any).data;
        expect(meta).toBeDefined();
        expect(meta.dmgPath).toBeTruthy();
        expect(meta.appName).toBe('GIMP.app');
        expect(meta.destinationPath).toBe('/Applications/GIMP.app');
        expect(meta.timestamp).toBeTruthy();

        // Verify installation on filesystem
        const appExistsAfter = fs.existsSync(appPath);
        expect(appExistsAfter).toBe(true);

        // Get installation stats
        const statsAfter = fs.statSync(appPath);
        const installTime = statsAfter.mtime;

        // Verify it's a recent installation (within last 5 minutes)
        const installAge = (Date.now() - installTime.getTime()) / 1000;
        expect(installAge).toBeLessThan(300); // 5 minutes

        // Log results
        console.log('📊 Test Results:\n');
        console.log(`  Duration: ${duration}s`);
        console.log(`  Status: ✅ Success`);
        console.log(`  Installation verified: ✅ Yes`);
        console.log(`  Installation time: ${installTime.toLocaleString()}`);
        console.log(`  Install age: ${installAge.toFixed(1)}s ago`);

        if (appExistsBefore) {
          console.log(`  Replaced existing: ✅ Yes`);
          expect(meta.replaced).toBe(true);
        } else {
          console.log(`  Fresh installation: ✅ Yes`);
        }

        console.log('\n📝 Output:');
        console.log('─────────────────────────────────────────────────────');
        console.log(result.content[0].text);
        console.log('─────────────────────────────────────────────────────\n');

        console.log('✅ E2E TEST PASSED - GIMP installed successfully!\n');
      },
      60000 // 60 second timeout for real installation
    );

    it('should provide helpful error for non-existent DMG', async () => {
      const result = await tool.execute({
        dmgPath: '~/Downloads/nonexistent-app.dmg'
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('DMG file not found');
    });

    it('should validate DMG file extension', async () => {
      // Create a temporary non-DMG file
      const tempPath = `${os.tmpdir()}/test-app.zip`;
      fs.writeFileSync(tempPath, 'test content');

      try {
        const result = await tool.execute({
          dmgPath: tempPath
        });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('must be a .dmg file');
      } finally {
        // Cleanup
        if (fs.existsSync(tempPath)) {
          fs.unlinkSync(tempPath);
        }
      }
    });
  });

  describe('Platform Compatibility', () => {
    it('should report correct platform requirements in tool properties', () => {
      expect(tool.id).toBe('1p_desktop_install_app');
      expect(tool.providerId).toBe('desktop');
      expect(tool.autoExecute).toBe(false); // Must require user approval
    });

    it('should have comprehensive description with workflow guidance', () => {
      expect(tool.description).toContain('browser MCP tools');
      expect(tool.description).toContain('1p_desktop_list_applications');
      expect(tool.description).toContain('NOT already installed');
    });
  });
});

/**
 * Running this test:
 *
 * 1. Full E2E test (requires GIMP DMG):
 *    npm test --workspace=@aglit-ai/desktop-app -- desktop-install-app-e2e.test.ts
 *
 * 2. Will automatically skip if:
 *    - Not running on macOS
 *    - GIMP DMG file not found at ~/Downloads/gimp-3.0.6-arm64.dmg
 *
 * Expected outcome:
 * - GIMP will be installed/replaced at /Applications/GIMP.app
 * - Test will verify successful installation
 * - Takes approximately 10-15 seconds
 *
 * Note: This is a REAL installation test - it actually installs the application!
 */
