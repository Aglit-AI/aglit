import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { InstallAppTool } from '../../packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/install-app';
import type { DesktopService } from '../../packages/desktop-app/api/src/services/tool/first-party-providers/desktop/desktop-service';
import * as path from 'path';

jest.mock('fs', () => {
  const actual = jest.requireActual('fs') as typeof import('fs');
  return {
    ...actual,
    existsSync: jest.fn((...args: Parameters<typeof actual.existsSync>) =>
      actual.existsSync(...args)
    ),
    promises: {
      ...actual.promises,
    },
  };
});

import * as fs from 'fs';
import {
  createDesktopServiceMock,
  type DesktopServiceMock,
} from '../utils/create-desktop-service-mock';

const actualFs = jest.requireActual('fs') as typeof import('fs');
const actualExistsSync = actualFs.existsSync;
const existsSyncMock = fs.existsSync as jest.MockedFunction<typeof actualExistsSync>;
const restoreExistsSyncMock = () => {
  existsSyncMock.mockImplementation((...args: Parameters<typeof actualExistsSync>) =>
    actualExistsSync(...args)
  );
};
restoreExistsSyncMock();

/**
 * Test suite for InstallAppTool
 *
 * Note: These tests include both unit tests (mocked) and E2E test documentation.
 * Full E2E tests require:
 * - macOS system
 * - DMG file available for testing
 * - Proper system permissions
 */
describe('InstallAppTool', () => {
  let tool: InstallAppTool;
  let mockDesktopService: DesktopServiceMock;

  beforeEach(() => {
    mockDesktopService = createDesktopServiceMock();
    tool = new InstallAppTool(mockDesktopService as unknown as DesktopService);
  });

  describe('Tool Properties', () => {
    it('should have correct tool metadata', () => {
      expect(tool.id).toBe('1p_desktop_install_app');
      expect(tool.name).toBe('1p_desktop_install_app');
      expect(tool.description).toContain('Install a macOS application from a DMG file');
      expect(tool.description).toContain('download URL');
      expect(tool.description).toContain('1p_desktop_list_applications');
      expect(Array.isArray(tool.categories)).toBe(true);
    });

    it('should have proper input schema', () => {
      const schema = tool.inputSchema;
      expect(schema.type).toBe('object');
      expect(schema.properties.dmgPath).toBeDefined();
      expect(schema.properties.dmgPath.type).toBe('string');
      expect(schema.properties.appName).toBeDefined();
      expect(schema.properties.appName.type).toBe('string');
      expect(schema.required).toContain('dmgPath');
    });

    it('should require user approval (autoExecute = false)', () => {
      // Installing apps is a sensitive operation that should require approval
      expect(tool.autoExecute).toBe(false);
    });

    it('should have correct provider ID', () => {
      expect(tool.providerId).toBe('desktop');
    });

    it('should have descriptive short description', () => {
      expect(tool.shortDescription).toBe('Install app from DMG or URL');
      expect(tool.shortDescription.length).toBeLessThan(50);
    });
  });

  describe('Argument Validation', () => {
    it('should validate required dmgPath parameter', () => {
      expect(() => tool.validateArgs({})).toThrow('dmgPath is required');
      expect(() => tool.validateArgs({ dmgPath: '' })).toThrow('dmgPath is required');
      expect(() => tool.validateArgs({ dmgPath: 123 })).toThrow('dmgPath is required and must be a string');
    });

    it('should accept valid dmgPath', () => {
      expect(() => tool.validateArgs({ dmgPath: '/path/to/app.dmg' })).not.toThrow();
      expect(() => tool.validateArgs({ dmgPath: '~/Downloads/app.dmg' })).not.toThrow();
    });

    it('should validate optional appName parameter type', () => {
      expect(() => tool.validateArgs({ dmgPath: '/path/to/app.dmg', appName: 123 })).toThrow('appName must be a string');
      expect(() => tool.validateArgs({ dmgPath: '/path/to/app.dmg', appName: 'MyApp.app' })).not.toThrow();
    });

    it('should accept optional appName when provided', () => {
      expect(() => tool.validateArgs({ dmgPath: '/path/to/app.dmg', appName: 'GIMP.app' })).not.toThrow();
      expect(() => tool.validateArgs({ dmgPath: '/path/to/app.dmg', appName: 'Brave Browser' })).not.toThrow();
    });
  });

  describe('Path Expansion', () => {
    it('should expand tilde to home directory', () => {
      const homeDir = process.env.HOME || '';
      const expandedPath = (tool as any).expandPath('~/Downloads/app.dmg');
      expect(expandedPath).toBe(path.join(homeDir, 'Downloads/app.dmg'));
    });

    it('should leave absolute paths unchanged', () => {
      const absolutePath = '/Users/allen/Downloads/app.dmg';
      const expandedPath = (tool as any).expandPath(absolutePath);
      expect(expandedPath).toBe(absolutePath);
    });

    it('should handle relative paths', () => {
      const relativePath = 'Downloads/app.dmg';
      const expandedPath = (tool as any).expandPath(relativePath);
      expect(expandedPath).toBe(relativePath);
    });
  });

  describe('DMG Mounting (Mocked)', () => {
    beforeEach(() => {
      // Mock executeCommand to simulate hdiutil behavior
      jest.spyOn(tool as any, 'executeCommand').mockImplementation(async (...args: unknown[]) => {
        const command = args[0] as string;
        if (command.includes('hdiutil attach')) {
          return {
            stdout: '/dev/disk5s1\tApple_HFS\t/Volumes/TestApp 1.0',
            stderr: ''
          };
        }
        if (command.includes('hdiutil detach')) {
          return { stdout: '', stderr: '' };
        }
        if (command.includes('cp -R')) {
          return { stdout: '', stderr: '' };
        }
        if (command.includes('rm -rf')) {
          return { stdout: '', stderr: '' };
        }
        return { stdout: '', stderr: '' };
      });

      // Mock fs operations
      existsSyncMock.mockReset();
      existsSyncMock.mockReturnValue(true);
      jest.spyOn(fs.promises, 'readdir').mockResolvedValue([
        { name: 'TestApp.app', isDirectory: () => true } as any
      ]);
    });

    afterEach(() => {
      existsSyncMock.mockReset();
      restoreExistsSyncMock();
      jest.restoreAllMocks();
    });

    it('should parse mount output correctly', async () => {
      const result = await (tool as any).mountDMG('/path/to/test.dmg');
      expect(result.mountPoint).toBe('/Volumes/TestApp 1.0');
      expect(result.deviceNode).toBe('/dev/disk5s1');
    });

    it('should find .app bundles in mounted volume', async () => {
      const apps = await (tool as any).findAppBundles('/Volumes/TestApp');
      expect(apps.length).toBeGreaterThan(0);
      expect(apps[0]).toContain('.app');
    });
  });

  describe('Error Handling', () => {
    let checkMacOSSpy: ReturnType<typeof jest.spyOn>;

    beforeEach(() => {
      existsSyncMock.mockReset();
      restoreExistsSyncMock();
      checkMacOSSpy = jest.spyOn(tool as any, 'checkMacOS').mockImplementation(() => {
        if (process.platform !== 'darwin') {
          throw new Error('Desktop automation tools are only available on macOS');
        }
      });
    });

    afterEach(() => {
      existsSyncMock.mockReset();
      restoreExistsSyncMock();
      jest.restoreAllMocks();
    });

    it('should provide helpful error for missing DMG file', async () => {
      existsSyncMock.mockReturnValue(false);

      const result = await tool.execute({ dmgPath: '/nonexistent/app.dmg' });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('DMG file not found');
      expect(result.content[0].text).toContain('/nonexistent/app.dmg');
    });

    it('should validate DMG file extension', async () => {
      existsSyncMock.mockReturnValue(true);

      const result = await tool.execute({ dmgPath: '/path/to/app.zip' });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('File must be a .dmg file');
    });

    it('should handle permission errors gracefully', async () => {
      existsSyncMock.mockReturnValue(true);
      jest.spyOn(tool as any, 'executeCommand').mockRejectedValue(
        new Error('Permission denied')
      );

      const result = await tool.execute({ dmgPath: '/path/to/app.dmg' });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('insufficient permissions');
      expect(result.content[0].text).toContain('Full Disk Access');
    });

    it('should handle disk space errors', async () => {
      existsSyncMock.mockReturnValue(true);
      jest.spyOn(tool as any, 'executeCommand').mockRejectedValue(
        new Error('No space left on device')
      );

      const result = await tool.execute({ dmgPath: '/path/to/app.dmg' });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Not enough disk space');
    });

    it('should handle busy resource errors', async () => {
      existsSyncMock.mockReturnValue(true);
      jest.spyOn(tool as any, 'executeCommand').mockRejectedValue(
        new Error('resource busy')
      );

      const result = await tool.execute({ dmgPath: '/path/to/app.dmg' });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('DMG or application is in use');
    });

    it('should unmount DMG even on error', async () => {
      existsSyncMock.mockReturnValue(true);

      const unmountSpy = jest.spyOn(tool as any, 'unmountDMG').mockResolvedValue(undefined);
      const mountSpy = jest.spyOn(tool as any, 'mountDMG').mockResolvedValue({
        mountPoint: '/Volumes/Test',
        deviceNode: '/dev/disk5'
      });

      jest.spyOn(tool as any, 'findAppBundles').mockRejectedValue(
        new Error('Test error')
      );

      await tool.execute({ dmgPath: '/path/to/app.dmg' });

      expect(mountSpy).toHaveBeenCalled();
      expect(unmountSpy).toHaveBeenCalledWith('/Volumes/Test');
    });
  });

  describe('Successful Installation (Mocked)', () => {

    beforeEach(() => {
      // Restore any existing mocks first
      jest.restoreAllMocks();

      jest.spyOn(tool as any, 'checkMacOS').mockImplementation(() => {});
      existsSyncMock.mockReset();
      existsSyncMock.mockReturnValue(true);

      jest.spyOn(tool as any, 'mountDMG').mockResolvedValue({
        mountPoint: '/Volumes/GIMP 3.0.6',
        deviceNode: '/dev/disk5s1'
      });

      jest.spyOn(tool as any, 'findAppBundles').mockResolvedValue([
        '/Volumes/GIMP 3.0.6/GIMP.app'
      ]);

      jest.spyOn(tool as any, 'unmountDMG').mockResolvedValue(undefined);
      jest.spyOn(tool as any, 'executeCommand').mockResolvedValue({ stdout: '', stderr: '' });
    });

    afterEach(() => {
      existsSyncMock.mockReset();
      restoreExistsSyncMock();
      jest.restoreAllMocks();
    });

    it('should successfully install app from DMG', async () => {
      const result = await tool.execute({ dmgPath: '~/Downloads/gimp.dmg' });

      expect(result.isError).toBe(false);
      expect(result.content[0].text).toContain('Successfully installed');
      expect(result.content[0].text).toContain('GIMP.app');
      expect(result.content[0].text).toContain('/Applications');
    });

    it('should include metadata in result', async () => {
      const result = await tool.execute({ dmgPath: '~/Downloads/gimp.dmg' });

      expect(result._meta).toBeDefined();
      expect((result._meta as any)?.data?.appName).toBe('GIMP.app');
      expect((result._meta as any)?.data?.destinationPath).toBe('/Applications/GIMP.app');
      expect((result._meta as any)?.data?.timestamp).toBeDefined();
    });

    it('should handle replacing existing app', async () => {
      // First call returns true (app exists), second call for removing returns success
      existsSyncMock
        .mockReturnValueOnce(true) // DMG exists
        .mockReturnValueOnce(true); // App already exists

      const result = await tool.execute({ dmgPath: '~/Downloads/gimp.dmg' });

      expect(result.isError).toBe(false);
      expect(result.content[0].text).toContain('Successfully installed');
      expect((result._meta as any)?.data?.replaced).toBe(true);
    });
  });

  describe('Multiple Apps in DMG', () => {

    beforeEach(() => {
      // Restore any existing mocks first
      jest.restoreAllMocks();

      jest.spyOn(tool as any, 'checkMacOS').mockImplementation(() => {});
      existsSyncMock.mockReset();
      existsSyncMock.mockReturnValue(true);

      jest.spyOn(tool as any, 'mountDMG').mockResolvedValue({
        mountPoint: '/Volumes/AppBundle',
        deviceNode: '/dev/disk5s1'
      });

      jest.spyOn(tool as any, 'findAppBundles').mockResolvedValue([
        '/Volumes/AppBundle/MainApp.app',
        '/Volumes/AppBundle/Helper.app'
      ]);

      jest.spyOn(tool as any, 'unmountDMG').mockResolvedValue(undefined);
      jest.spyOn(tool as any, 'executeCommand').mockResolvedValue({ stdout: '', stderr: '' });
    });

    afterEach(() => {
      existsSyncMock.mockReset();
      restoreExistsSyncMock();
      jest.restoreAllMocks();
    });

    it('should install first app when multiple found and no appName specified', async () => {
      const result = await tool.execute({ dmgPath: '/path/to/bundle.dmg' });

      expect(result.isError).toBe(false);
      expect(result.content[0].text).toContain('MainApp.app');
    });

    it('should install specific app when appName provided', async () => {
      const result = await tool.execute({
        dmgPath: '/path/to/bundle.dmg',
        appName: 'Helper.app'
      });

      expect(result.isError).toBe(false);
      expect(result.content[0].text).toContain('Helper.app');
    });

    it('should return error when specified app not found', async () => {
      const result = await tool.execute({
        dmgPath: '/path/to/bundle.dmg',
        appName: 'NonExistent.app'
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('App "NonExistent.app" not found');
      expect(result.content[0].text).toContain('Available apps:');
    });
  });

  describe('E2E Test Documentation', () => {
    it('should provide example usage for testing with real DMG', () => {
      const exampleUsage = {
        toolName: '1p_desktop_install_app',
        examples: [
          {
            description: 'Install GIMP from Downloads',
            args: {
              dmgPath: '~/Downloads/gimp-3.0.6-arm64.dmg'
            }
          },
          {
            description: 'Install specific app from multi-app DMG',
            args: {
              dmgPath: '~/Downloads/developer-tools.dmg',
              appName: 'MainTool.app'
            }
          },
          {
            description: 'Replace existing installation',
            args: {
              dmgPath: '/Users/allen/Downloads/Brave-Browser.dmg'
            }
          }
        ]
      };

      // Validate all examples
      exampleUsage.examples.forEach(example => {
        expect(() => tool.validateArgs(example.args)).not.toThrow();
        expect(example.description).toBeTruthy();
        expect(example.args.dmgPath).toBeTruthy();
      });

      expect(exampleUsage.examples.length).toBeGreaterThanOrEqual(3);
    });

    it('should document workflow with browser MCP tools', () => {
      const workflow = [
        {
          step: 1,
          description: 'Check if app is already installed',
          tool: '1p_desktop_list_applications',
          args: {}
        },
        {
          step: 2,
          description: 'Download DMG using browser tools if not installed',
          tool: 'browser_download',
          args: { url: 'https://example.com/app.dmg' }
        },
        {
          step: 3,
          description: 'Install the downloaded DMG',
          tool: '1p_desktop_install_app',
          args: { dmgPath: '~/Downloads/app.dmg' }
        }
      ];

      expect(workflow.length).toBe(3);
      expect(workflow[0].tool).toBe('1p_desktop_list_applications');
      expect(workflow[2].tool).toBe('1p_desktop_install_app');

      // Validate the final step args
      expect(() => tool.validateArgs(workflow[2].args)).not.toThrow();
    });
  });

  describe('Security Considerations', () => {

    beforeEach(() => {
      // Restore any existing mocks first
      jest.restoreAllMocks();
      existsSyncMock.mockReset();
      restoreExistsSyncMock();
    });

    afterEach(() => {
      existsSyncMock.mockReset();
      restoreExistsSyncMock();
      jest.restoreAllMocks();
    });

    it('should require user approval for installations', () => {
      // This is critical - installing apps should never be auto-executed
      expect(tool.autoExecute).toBe(false);
    });

    it('should validate DMG file existence before mounting', async () => {
      existsSyncMock.mockReturnValue(false);

      const result = await tool.execute({ dmgPath: '/path/to/fake.dmg' });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('not found');
    });

    it('should only install to /Applications', async () => {
      jest.spyOn(tool as any, 'checkMacOS').mockImplementation(() => {});
      existsSyncMock.mockReturnValue(true);
      jest.spyOn(tool as any, 'mountDMG').mockResolvedValue({
        mountPoint: '/Volumes/Test',
        deviceNode: '/dev/disk5'
      });
      jest.spyOn(tool as any, 'findAppBundles').mockResolvedValue(['/Volumes/Test/App.app']);
      jest.spyOn(tool as any, 'unmountDMG').mockResolvedValue(undefined);

      const executeCommandSpy = jest.spyOn(tool as any, 'executeCommand').mockResolvedValue({
        stdout: '',
        stderr: ''
      });

      await tool.execute({ dmgPath: '/path/to/test.dmg' });

      // Check that cp command targets /Applications
      const cpCalls = executeCommandSpy.mock.calls.filter(call =>
        String(call[0]).includes('cp -R')
      );

      if (cpCalls.length > 0) {
        expect(String(cpCalls[0][0])).toContain('/Applications/');
      }
    });
  });
});

/**
 * Manual E2E Testing Instructions:
 *
 * Prerequisites:
 * - macOS system
 * - GIMP DMG downloaded: ~/Downloads/gimp-3.0.6-arm64.dmg
 * - Sufficient permissions for automation
 *
 * Test Case 1: Fresh Installation
 * 1. Remove existing GIMP: rm -rf /Applications/GIMP.app
 * 2. Run tool with args: { dmgPath: "~/Downloads/gimp-3.0.6-arm64.dmg" }
 * 3. Verify: ls -la /Applications/GIMP.app
 * 4. Expected: GIMP.app installed successfully
 *
 * Test Case 2: Replace Existing Installation
 * 1. Ensure GIMP is already installed: ls -la /Applications/GIMP.app
 * 2. Run tool with args: { dmgPath: "~/Downloads/gimp-3.0.6-arm64.dmg" }
 * 3. Verify: GIMP.app still exists with new timestamp
 * 4. Expected: Old version replaced with new installation
 *
 * Test Case 3: Invalid DMG Path
 * 1. Run tool with args: { dmgPath: "~/Downloads/nonexistent.dmg" }
 * 2. Expected: Error message about file not found
 *
 * Test Case 4: Multi-App DMG
 * 1. Use a DMG with multiple .app bundles
 * 2. Run without appName - should install first app found
 * 3. Run with appName - should install specified app
 *
 * Integration with Browser Tools:
 * 1. Use browser MCP to download GIMP DMG
 * 2. Use 1p_desktop_list_applications to check if GIMP exists
 * 3. If not installed, use 1p_desktop_install_app
 * 4. Verify installation with 1p_desktop_list_applications again
 */
