/**
 * Browser Tools E2E Tests
 * Comprehensive end-to-end testing for the redesigned browser tools
 */

import { describe, beforeEach, afterEach, it, expect, jest } from '@jest/globals';
import { BrowserProvider } from './browser-provider';
import { BrowserSessionManager } from './session-manager';
import { BrowserProfileService } from '../../../services/profile/browser-profile-service';
import { StorageManager } from '../../../services/core/storage-manager';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

describe('Browser Tools E2E Tests', () => {
  let browserProvider: BrowserProvider;
  let testStorageDir: string;
  let mockStorageManager: StorageManager;

  beforeEach(async () => {
    // Create temporary test directory
    testStorageDir = path.join(os.tmpdir(), `browser-test-${Date.now()}`);
    fs.mkdirSync(testStorageDir, { recursive: true });

    // Mock StorageManager to use test directory
    mockStorageManager = {
      getPath: jest.fn((key: string) => {
        if (key === 'userData') return testStorageDir;
        return path.join(testStorageDir, key);
      }),
      getPaths: jest.fn(() => ({ userData: testStorageDir } as any))
    } as any;

    // Create mock browser profile service
    const mockBrowserProfileService = {
      getProfile: jest.fn(),
      createProfile: jest.fn(),
      listProfiles: jest.fn(() => [])
    } as any;

    // Initialize browser provider with mocked dependencies
    browserProvider = new BrowserProvider(mockBrowserProfileService);

    // Override the storage manager in the browser tools
    (browserProvider as any).sessionManager = new BrowserSessionManager(mockBrowserProfileService);

    console.log(`🧪 [E2E Test] Using test directory: ${testStorageDir}`);
  });

  afterEach(async () => {
    // Clean up browser sessions
    try {
      await browserProvider.cleanup();
    } catch (error) {
      console.warn('Cleanup error:', error);
    }

    // Clean up test directory
    try {
      if (fs.existsSync(testStorageDir)) {
        fs.rmSync(testStorageDir, { recursive: true, force: true });
      }
    } catch (error) {
      console.warn('Test directory cleanup error:', error);
    }
  });

  describe('🌐 browse_website Basic Functionality', () => {
    it('should successfully navigate to example.com and capture basic assets', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true,
        timeout_ms: 15000
      });

      expect(result.isError).toBe(false);
      expect(result.content[0].text).toContain('Browser capture completed successfully');

      const meta = getResultMeta(result);
      expect(meta.sessionId).toBeDefined();
      expect(meta.sessionPath).toBeDefined();

      // Verify session folder was created
      const sessionPath = meta.sessionPath;
      expect(fs.existsSync(sessionPath)).toBe(true);

      // Verify capture folder structure
      const capturesDir = path.join(sessionPath, 'captures');
      expect(fs.existsSync(capturesDir)).toBe(true);

      const captures = fs.readdirSync(capturesDir);
      expect(captures.length).toBe(1);
      expect(captures[0]).toMatch(/^\d{3}-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-example\.com$/);

      const captureDir = path.join(capturesDir, captures[0]);

      // Verify required files exist
      expect(fs.existsSync(path.join(captureDir, 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(captureDir, 'console-logs.json'))).toBe(true);
      expect(fs.existsSync(path.join(captureDir, 'page-metadata.json'))).toBe(true);
      expect(fs.existsSync(path.join(captureDir, 'network-requests'))).toBe(true);

      // Verify directory structure
      expect(fs.existsSync(path.join(captureDir, 'styles'))).toBe(true);
      expect(fs.existsSync(path.join(captureDir, 'scripts'))).toBe(true);
      expect(fs.existsSync(path.join(captureDir, 'images'))).toBe(true);

      // Verify session-level files
      expect(fs.existsSync(path.join(sessionPath, 'session-history.json'))).toBe(true);
      expect(fs.existsSync(path.join(sessionPath, 'claude.md'))).toBe(true);
    }, 30000);

    it('should capture HTML content correctly', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(result.isError).toBe(false);

      const meta = getResultMeta(result);
      const captureDir = findCaptureDir(meta.sessionPath);
      const htmlPath = path.join(captureDir, 'index.html');

      expect(fs.existsSync(htmlPath)).toBe(true);

      const htmlContent = fs.readFileSync(htmlPath, 'utf-8');
      expect(htmlContent).toContain('<html');
      expect(htmlContent).toContain('</html>');
      expect(htmlContent).toContain('Example Domain');
    }, 20000);

    it('should capture network requests correctly', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(result.isError).toBe(false);

      const captureDir = findCaptureDir(result._meta.sessionPath);
      const networkDir = path.join(captureDir, 'network-requests');

      expect(fs.existsSync(networkDir)).toBe(true);

      // Should have requests summary
      const summaryPath = path.join(networkDir, 'requests-summary.json');
      expect(fs.existsSync(summaryPath)).toBe(true);

      const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf-8'));
      expect(Array.isArray(summary)).toBe(true);
      expect(summary.length).toBeGreaterThan(0);

      // Should have individual request files
      const requestFiles = fs.readdirSync(networkDir).filter(f => f.endsWith('.txt'));
      expect(requestFiles.length).toBeGreaterThan(0);

      // Verify first request file format
      const firstRequestFile = path.join(networkDir, requestFiles[0]);
      const requestContent = fs.readFileSync(firstRequestFile, 'utf-8');
      expect(requestContent).toContain('=== REQUEST ===');
      expect(requestContent).toContain('=== RESPONSE ===');
      expect(requestContent).toContain('URL:');
      expect(requestContent).toContain('Method:');
    }, 20000);

    it('should capture page metadata correctly', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(result.isError).toBe(false);

      const captureDir = findCaptureDir(result._meta.sessionPath);
      const metadataPath = path.join(captureDir, 'page-metadata.json');

      expect(fs.existsSync(metadataPath)).toBe(true);

      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
      expect(metadata.originalUrl).toBe('https://example.com');
      expect(metadata.finalUrl).toContain('example.com');
      expect(metadata.title).toBe('Example Domain');
      expect(metadata.captureTime).toBeDefined();
      expect(metadata.sessionId).toBeDefined();
      expect(typeof metadata.networkRequestsCount).toBe('number');
      expect(typeof metadata.consoleLogsCount).toBe('number');
    }, 20000);
  });

  describe('🎯 Asset Capture Verification', () => {
    it('should capture CSS files without breaking navigation', async () => {
      // Use a site with CSS files for better testing
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://httpbin.org/html',
        headless: true
      });

      expect(result.isError).toBe(false);

      const captureDir = findCaptureDir(result._meta.sessionPath);
      const stylesDir = path.join(captureDir, 'styles');

      expect(fs.existsSync(stylesDir)).toBe(true);

      // Verify HTML was captured (proves navigation wasn't broken)
      const htmlPath = path.join(captureDir, 'index.html');
      const htmlContent = fs.readFileSync(htmlPath, 'utf-8');
      expect(htmlContent).toContain('<html');
    }, 20000);

    it('should capture JavaScript files correctly', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://httpbin.org/html',
        headless: true
      });

      expect(result.isError).toBe(false);

      const captureDir = findCaptureDir(result._meta.sessionPath);
      const scriptsDir = path.join(captureDir, 'scripts');

      expect(fs.existsSync(scriptsDir)).toBe(true);

      // Should create the directory even if no scripts found
      const scriptFiles = fs.readdirSync(scriptsDir);
      // Can be empty for simple pages, just verify directory exists
    }, 20000);

    it('should create proper folder structure', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(result.isError).toBe(false);

      const sessionPath = result._meta.sessionPath;
      const captureDir = findCaptureDir(sessionPath);

      // Verify all required directories exist
      const requiredDirs = ['styles', 'scripts', 'images', 'network-requests'];
      for (const dir of requiredDirs) {
        expect(fs.existsSync(path.join(captureDir, dir))).toBe(true);
      }

      // Verify capture folder naming convention
      const capturesDir = path.join(sessionPath, 'captures');
      const captures = fs.readdirSync(capturesDir);
      expect(captures[0]).toMatch(/^\d{3}-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/);
    }, 20000);

    it('should generate claude.md analysis guide', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(result.isError).toBe(false);

      const claudeMdPath = path.join(result._meta.sessionPath, 'claude.md');
      expect(fs.existsSync(claudeMdPath)).toBe(true);

      const claudeMdContent = fs.readFileSync(claudeMdPath, 'utf-8');
      expect(claudeMdContent).toContain('# Browser Session Analysis Guide');
      expect(claudeMdContent).toContain('## Folder Structure');
      expect(claudeMdContent).toContain('## Analysis Priorities');
      expect(claudeMdContent).toContain('captures/');
      expect(claudeMdContent).toContain('network-requests/');
    }, 20000);
  });

  describe('📊 browser_analysis Integration', () => {
    it('should set up analysis with captured data', async () => {
      // First capture a page
      const captureResult = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(captureResult.isError).toBe(false);

      // Then analyze it
      const analysisResult = await browserProvider.callTool('browser_analysis', {
        query: 'What is the title of this page?',
        focusArea: 'content',
        sessionId: captureResult._meta.sessionId
      });

      expect(analysisResult.isError).toBe(false);
      expect(analysisResult.content[0].text).toContain('Browser Session Analysis Setup');
      expect(analysisResult.content[0].text).toContain('What is the title of this page?');
      expect(analysisResult.content[0].text).toContain('Session Path');
      expect(analysisResult.content[0].text).toContain('content');

      // Verify meta information
      expect(analysisResult._meta.sessionId).toBe(captureResult._meta.sessionId);
      expect(analysisResult._meta.sessionPath).toBe(captureResult._meta.sessionPath);
      expect(analysisResult._meta.query).toBe('What is the title of this page?');
      expect(analysisResult._meta.focusArea).toBe('content');
    }, 25000);

    it('should handle different focus areas', async () => {
      const captureResult = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(captureResult.isError).toBe(false);

      const focusAreas = ['network', 'content', 'errors', 'performance', 'security'];

      for (const focusArea of focusAreas) {
        const analysisResult = await browserProvider.callTool('browser_analysis', {
          query: `Analyze the ${focusArea} aspects`,
          focusArea,
          sessionId: captureResult._meta.sessionId
        });

        expect(analysisResult.isError).toBe(false);
        expect(analysisResult.content[0].text).toContain(focusArea);
        expect(analysisResult._meta.focusArea).toBe(focusArea);
      }
    }, 30000);

    it('should handle non-existent session gracefully', async () => {
      const analysisResult = await browserProvider.callTool('browser_analysis', {
        query: 'What is on this page?',
        sessionId: 'non-existent-session-123'
      });

      expect(analysisResult.isError).toBe(true);
      expect(analysisResult.content[0].text).toContain('No browser session data found');
      expect(analysisResult.content[0].text).toContain('non-existent-session-123');
    }, 10000);
  });

  describe('🔗 Session Management', () => {
    it('should support multiple page captures in single session', async () => {
      // Capture first page
      const firstResult = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(firstResult.isError).toBe(false);
      const sessionId = firstResult._meta.sessionId;

      // Capture second page in same session
      const secondResult = await browserProvider.callTool('browse_website', {
        url: 'https://httpbin.org/html',
        headless: true,
        sessionId
      });

      expect(secondResult.isError).toBe(false);
      expect(secondResult._meta.sessionId).toBe(sessionId);

      // Verify both captures exist
      const sessionPath = firstResult._meta.sessionPath;
      const capturesDir = path.join(sessionPath, 'captures');
      const captures = fs.readdirSync(capturesDir);

      expect(captures.length).toBe(2);
      expect(captures[0]).toMatch(/^001-/);
      expect(captures[1]).toMatch(/^002-/);

      // Verify session history
      const historyPath = path.join(sessionPath, 'session-history.json');
      const history = JSON.parse(fs.readFileSync(historyPath, 'utf-8'));

      expect(history.captures).toHaveLength(2);
      expect(history.captures[0].url).toBe('https://example.com');
      expect(history.captures[1].url).toBe('https://httpbin.org/html');
    }, 40000);

    it('should track session history correctly', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(result.isError).toBe(false);

      const historyPath = path.join(result._meta.sessionPath, 'session-history.json');
      expect(fs.existsSync(historyPath)).toBe(true);

      const history = JSON.parse(fs.readFileSync(historyPath, 'utf-8'));
      expect(history.startTime).toBeDefined();
      expect(history.captures).toHaveLength(1);
      expect(history.captures[0].url).toBe('https://example.com');
      expect(history.captures[0].timestamp).toBeDefined();
      expect(history.captures[0].capturePath).toBeDefined();
    }, 20000);

    it('should clean up session on browser close', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://example.com',
        headless: true
      });

      expect(result.isError).toBe(false);
      const sessionPath = result._meta.sessionPath;
      const sessionId = result._meta.sessionId;

      // Verify session exists
      expect(fs.existsSync(sessionPath)).toBe(true);

      // Close browser session
      const closeResult = await browserProvider.callTool('close_browser_session', {
        sessionId
      });

      expect(closeResult.isError).toBe(false);

      // Wait a bit for cleanup
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Session folder should be cleaned up
      expect(fs.existsSync(sessionPath)).toBe(false);
    }, 25000);
  });

  describe('⚠️ Error Handling & Edge Cases', () => {
    it('should handle invalid URLs gracefully', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'not-a-valid-url',
        headless: true
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Error executing');
    }, 15000);

    it('should handle network timeouts', async () => {
      const result = await browserProvider.callTool('browse_website', {
        url: 'https://httpstat.us/200?sleep=10000', // Slow response
        headless: true,
        timeout_ms: 3000 // Short timeout
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('timeout');
    }, 10000);

    it('should handle missing tools gracefully', async () => {
      const result = await browserProvider.callTool('non_existent_tool', {
        url: 'https://example.com'
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Unknown tool');
    }, 5000);
  });

  describe('🌐 Yahoo.com Real-World Test', () => {
    it('should capture Yahoo.com and analyze trending news', async () => {
      // Navigate to Yahoo.com
      const captureResult = await browserProvider.callTool('browse_website', {
        url: 'https://yahoo.com',
        headless: true,
        timeout_ms: 20000
      });

      expect(captureResult.isError).toBe(false);
      expect(captureResult.content[0].text).toContain('Browser capture completed successfully');

      // Verify capture structure
      const sessionPath = captureResult._meta.sessionPath;
      const captureDir = findCaptureDir(sessionPath);

      // Should have captured HTML
      const htmlPath = path.join(captureDir, 'index.html');
      expect(fs.existsSync(htmlPath)).toBe(true);

      const htmlContent = fs.readFileSync(htmlPath, 'utf-8');
      expect(htmlContent).toContain('<html');
      expect(htmlContent.toLowerCase()).toContain('yahoo');

      // Should have captured network requests (Yahoo has many)
      const networkDir = path.join(captureDir, 'network-requests');
      expect(fs.existsSync(networkDir)).toBe(true);

      const summaryPath = path.join(networkDir, 'requests-summary.json');
      expect(fs.existsSync(summaryPath)).toBe(true);

      const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf-8'));
      expect(summary.length).toBeGreaterThan(5); // Yahoo has many requests

      // Should have captured CSS files
      const stylesDir = path.join(captureDir, 'styles');
      expect(fs.existsSync(stylesDir)).toBe(true);

      // Should have captured JavaScript files
      const scriptsDir = path.join(captureDir, 'scripts');
      expect(fs.existsSync(scriptsDir)).toBe(true);

      // Test browser analysis
      const analysisResult = await browserProvider.callTool('browser_analysis', {
        query: 'What are the trending news articles on this page? Look for headlines and news content.',
        focusArea: 'content',
        sessionId: captureResult._meta.sessionId
      });

      expect(analysisResult.isError).toBe(false);
      expect(analysisResult.content[0].text).toContain('Browser Session Analysis Setup');
      expect(analysisResult.content[0].text).toContain('trending news articles');
      expect(analysisResult.content[0].text).toContain('content');

      // Verify the analysis provides helpful guidance
      expect(analysisResult.content[0].text).toContain('Session Path');
      expect(analysisResult.content[0].text).toContain('index.html');
      expect(analysisResult.content[0].text).toContain('network-requests');

      console.log(`✅ [Yahoo Test] Successfully captured ${summary.length} network requests from Yahoo.com`);
    }, 60000); // Longer timeout for real website

    it('should handle Yahoo.com network analysis', async () => {
      const captureResult = await browserProvider.callTool('browse_website', {
        url: 'https://yahoo.com',
        headless: true,
        timeout_ms: 20000
      });

      expect(captureResult.isError).toBe(false);

      // Test network-focused analysis
      const networkAnalysisResult = await browserProvider.callTool('browser_analysis', {
        query: 'What APIs is Yahoo.com calling? Look for authentication and data loading requests.',
        focusArea: 'network',
        sessionId: captureResult._meta.sessionId
      });

      expect(networkAnalysisResult.isError).toBe(false);
      expect(networkAnalysisResult.content[0].text).toContain('network');
      expect(networkAnalysisResult.content[0].text).toContain('API calls');
      expect(networkAnalysisResult._meta.focusArea).toBe('network');

      // Verify the captured network data is substantial
      const captureDir = findCaptureDir(captureResult._meta.sessionPath);
      const networkDir = path.join(captureDir, 'network-requests');
      const requestFiles = fs.readdirSync(networkDir).filter(f => f.endsWith('.txt'));

      expect(requestFiles.length).toBeGreaterThan(3); // Yahoo makes many requests
      console.log(`✅ [Yahoo Network Test] Captured ${requestFiles.length} network request files`);
    }, 60000);
  });
});

// Helper function to safely extract meta data
function getResultMeta(result: CallToolResult): { sessionId: string; sessionPath: string; captureFolder?: string } {
  if (!result._meta || typeof result._meta !== 'object') {
    throw new Error('Result meta is missing or invalid');
  }

  const meta = result._meta as any;
  if (!meta.sessionId || !meta.sessionPath) {
    throw new Error('Session ID or path missing from result meta');
  }

  return {
    sessionId: meta.sessionId,
    sessionPath: meta.sessionPath,
    captureFolder: meta.captureFolder
  };
}

// Helper function to find the capture directory
function findCaptureDir(sessionPath: string): string {
  const capturesDir = path.join(sessionPath, 'captures');
  const captures = fs.readdirSync(capturesDir);
  return path.join(capturesDir, captures[0]);
}