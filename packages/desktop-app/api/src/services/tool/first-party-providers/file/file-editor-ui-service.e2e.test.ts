/**
 * file-editor-ui-service.e2e.test.ts
 *
 * E2E tests for FileEditorUIService - IDE detection and file opening.
 * Run with: npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/file/file-editor-ui-service.e2e.test.ts
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileEditorUIService, SupportedIDE } from './file-editor-ui-service';

// Test utilities
function log(message: string, ...args: any[]) {
  console.log(`[Test] ${message}`, ...args);
}

function pass(testName: string) {
  console.log(`✅ ${testName}`);
}

function fail(testName: string, error?: string) {
  console.log(`❌ ${testName}${error ? `: ${error}` : ''}`);
}

// Create a temporary test file
function createTestFile(): string {
  const tmpDir = os.tmpdir();
  const testFile = path.join(tmpDir, `test-file-${Date.now()}.txt`);
  const content = Array.from({ length: 50 }, (_, i) => `Line ${i + 1}: This is test content`).join(
    '\n'
  );
  fs.writeFileSync(testFile, content, 'utf8');
  return testFile;
}

// Clean up test file
function cleanupTestFile(filePath: string) {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup errors
  }
}

async function testDetectRunningIDE() {
  const testName = 'detectRunningIDE';
  try {
    // Clear cache to ensure fresh detection
    FileEditorUIService.clearCache();

    const runningIDE = await FileEditorUIService.detectRunningIDE();

    if (runningIDE) {
      log(`Detected running IDE: ${runningIDE}`);
      pass(`${testName} - found: ${runningIDE}`);
    } else {
      log('No running IDE detected (this is OK if no IDE is open)');
      pass(`${testName} - no IDE running`);
    }
    return runningIDE;
  } catch (error: any) {
    fail(testName, error?.message);
    return null;
  }
}

async function testDetectInstalledIDEs() {
  const testName = 'detectInstalledIDEs';
  try {
    // Clear cache to ensure fresh detection
    FileEditorUIService.clearCache();

    const installedIDEs = await FileEditorUIService.detectInstalledIDEs();

    if (installedIDEs.length > 0) {
      log(`Found ${installedIDEs.length} installed IDE(s): ${installedIDEs.join(', ')}`);
      pass(`${testName} - found: ${installedIDEs.join(', ')}`);
    } else {
      log('No IDEs detected as installed');
      pass(`${testName} - none installed`);
    }
    return installedIDEs;
  } catch (error: any) {
    fail(testName, error?.message);
    return [];
  }
}

async function testGetSupportedIDEs() {
  const testName = 'getSupportedIDEs';
  try {
    const supportedIDEs = FileEditorUIService.getSupportedIDEs();

    if (supportedIDEs.length > 0) {
      log(`${supportedIDEs.length} supported IDEs configured`);
      // Verify expected IDEs are present
      const expectedIDEs: SupportedIDE[] = ['cursor', 'vscode', 'zed', 'sublime', 'textedit'];
      const foundExpected = expectedIDEs.filter(id => supportedIDEs.some(ide => ide.id === id));
      log(`Found expected IDEs: ${foundExpected.join(', ')}`);
      pass(testName);
    } else {
      fail(testName, 'No supported IDEs returned');
    }
    return supportedIDEs;
  } catch (error: any) {
    fail(testName, error?.message);
    return [];
  }
}

async function testIsIDEAvailable() {
  const testName = 'isIDEAvailable';
  try {
    // Test a few common IDEs
    const idesToCheck: SupportedIDE[] = ['vscode', 'cursor', 'textedit'];
    const results: Record<string, boolean> = {};

    for (const ide of idesToCheck) {
      results[ide] = await FileEditorUIService.isIDEAvailable(ide);
    }

    log('IDE availability:', results);

    // TextEdit should always be available on macOS
    if (process.platform === 'darwin' && !results['textedit']) {
      fail(testName, 'TextEdit should be available on macOS');
      return;
    }

    pass(testName);
  } catch (error: any) {
    fail(testName, error?.message);
  }
}

async function testOpenInEditor(skipActualOpen = false) {
  const testName = 'openInEditor';
  const testFile = createTestFile();

  try {
    log(`Created test file: ${testFile}`);

    if (skipActualOpen) {
      log('Skipping actual file open (set skipActualOpen=false to test)');
      pass(`${testName} - skipped`);
      return;
    }

    // Clear cache
    FileEditorUIService.clearCache();

    // Test opening file at line 25
    const result = await FileEditorUIService.openInEditor({
      filePath: testFile,
      line: 25,
      focus: true,
    });

    if (result.success) {
      log(`Successfully opened file in ${result.displayName} (${result.ide})`);
      pass(`${testName} - opened in ${result.ide}`);
    } else {
      // On CI or headless environments, this might fail - that's OK
      log(`Could not open file: ${result.error}`);
      if (result.error?.includes('No supported editor')) {
        pass(`${testName} - no editor available (expected in headless)`);
      } else {
        fail(testName, result.error);
      }
    }
  } catch (error: any) {
    fail(testName, error?.message);
  } finally {
    // Give a moment before cleanup so the file can be opened
    await new Promise(resolve => setTimeout(resolve, 1000));
    cleanupTestFile(testFile);
  }
}

async function testCacheInvalidation() {
  const testName = 'cacheInvalidation';
  try {
    // First detection - populates cache
    await FileEditorUIService.detectRunningIDE();
    await FileEditorUIService.detectInstalledIDEs();

    // Clear cache
    FileEditorUIService.clearCache();

    // Second detection - should work after cache clear
    const running = await FileEditorUIService.detectRunningIDE();
    const installed = await FileEditorUIService.detectInstalledIDEs();

    log(`After cache clear - running: ${running ?? 'none'}, installed: ${installed.length}`);
    pass(testName);
  } catch (error: any) {
    fail(testName, error?.message);
  }
}

async function testOpenInWorkspace(skipActualOpen = false) {
  const testName = 'openInWorkspace';

  // Use a real file from the aglit-ai workspace
  // __dirname is packages/desktop-app/api/src/services/tool/first-party-providers/file
  const workspaceRoot = path.resolve(__dirname, '../../../../../../../..');
  const testFile = path.join(
    workspaceRoot,
    'packages/desktop-app/api/src/services/tool/first-party-providers/file/file-editor-ui-service.ts'
  );

  try {
    if (!fs.existsSync(testFile)) {
      log(`Workspace file not found: ${testFile}`);
      fail(testName, 'Test file not found in workspace');
      return;
    }

    log(`Testing workspace file: ${testFile}`);
    log(`Workspace root: ${workspaceRoot}`);

    if (skipActualOpen) {
      log('Skipping actual file open (set TEST_OPEN_WORKSPACE=true to test)');
      pass(`${testName} - skipped`);
      return;
    }

    // Clear cache
    FileEditorUIService.clearCache();

    // Open file at line 50 (should open in the aglit-ai workspace window)
    const result = await FileEditorUIService.openInEditor({
      filePath: testFile,
      line: 50,
      focus: true,
    });

    if (result.success) {
      log(`Successfully opened workspace file in ${result.displayName} (${result.ide})`);
      log('Verify: The file should have opened in the aglit-ai workspace window at line 50');
      pass(`${testName} - opened in ${result.ide}`);
    } else {
      log(`Could not open workspace file: ${result.error}`);
      fail(testName, result.error);
    }
  } catch (error: any) {
    fail(testName, error?.message);
  }
}

async function testOpenMultipleFilesInWorkspace(skipActualOpen = false) {
  const testName = 'openMultipleFilesInWorkspace';

  // Use multiple real files from different parts of the aglit-ai workspace
  // __dirname is packages/desktop-app/api/src/services/tool/first-party-providers/file
  const workspaceRoot = path.resolve(__dirname, '../../../../../../../..');
  const testFiles = [
    {
      path: path.join(
        workspaceRoot,
        'packages/desktop-app/api/src/services/tool/first-party-providers/file/tools/view-file.ts'
      ),
      line: 25,
    },
    {
      path: path.join(workspaceRoot, 'packages/types/src/index.ts'),
      line: 10,
    },
  ];

  try {
    // Verify files exist
    for (const file of testFiles) {
      if (!fs.existsSync(file.path)) {
        log(`Workspace file not found: ${file.path}`);
        fail(testName, 'Test file not found in workspace');
        return;
      }
    }

    log(`Testing ${testFiles.length} workspace files`);

    if (skipActualOpen) {
      log('Skipping actual file open (set TEST_OPEN_WORKSPACE=true to test)');
      pass(`${testName} - skipped`);
      return;
    }

    // Clear cache
    FileEditorUIService.clearCache();

    // Open each file - they should all open in the same workspace window
    for (const file of testFiles) {
      const result = await FileEditorUIService.openInEditor({
        filePath: file.path,
        line: file.line,
        focus: true,
      });

      if (result.success) {
        log(`Opened ${path.basename(file.path)} at line ${file.line} in ${result.ide}`);
      } else {
        fail(testName, `Failed to open ${path.basename(file.path)}: ${result.error}`);
        return;
      }

      // Small delay between opens
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    log('Verify: All files should have opened in the same aglit-ai workspace window');
    pass(testName);
  } catch (error: any) {
    fail(testName, error?.message);
  }
}

async function runAllTests() {
  console.log('\n========================================');
  console.log('FileEditorUIService E2E Tests');
  console.log('========================================\n');

  console.log(`Platform: ${process.platform}`);
  console.log(`Node version: ${process.version}`);
  console.log('');

  // Run detection tests
  await testGetSupportedIDEs();
  const runningIDE = await testDetectRunningIDE();
  const installedIDEs = await testDetectInstalledIDEs();
  await testIsIDEAvailable();
  await testCacheInvalidation();

  // Only test actual file opening if we have an IDE available
  const skipActualOpen = process.env.TEST_OPEN_FILE !== 'true';
  if (!skipActualOpen) {
    console.log('\n--- File Opening Test (temp file) ---');
  }
  await testOpenInEditor(skipActualOpen);

  // Test workspace-aware file opening
  const skipWorkspaceOpen = process.env.TEST_OPEN_WORKSPACE !== 'true';
  if (!skipWorkspaceOpen) {
    console.log('\n--- Workspace File Opening Tests ---');
  }
  await testOpenInWorkspace(skipWorkspaceOpen);
  await testOpenMultipleFilesInWorkspace(skipWorkspaceOpen);

  console.log('\n========================================');
  console.log('Test Summary');
  console.log('========================================');
  console.log(`Running IDE: ${runningIDE ?? 'None detected'}`);
  console.log(`Installed IDEs: ${installedIDEs.length > 0 ? installedIDEs.join(', ') : 'None'}`);
  console.log('');
  console.log('To test file opening, run with:');
  console.log('  TEST_OPEN_FILE=true npx tsx <this-file>');
  console.log('');
  console.log('To test workspace-aware opening (uses aglit-ai files):');
  console.log('  TEST_OPEN_WORKSPACE=true npx tsx <this-file>');
  console.log('========================================\n');
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('File editor UI service E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  // Run tests
  runAllTests().catch(console.error);
}
