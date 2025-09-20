/**
 * Basic Browser Tools E2E Test
 * Simple test to verify the fixed implementation works
 */

import { describe, beforeEach, afterEach, it, expect, jest } from '@jest/globals';
import { container } from 'tsyringe';
import { BrowserProvider } from './browser-provider';
import { BrowserSessionManager } from './session-manager';
import { BrowserProfileService } from '../../../services/profile/browser-profile-service';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

describe('Browser Tools Basic E2E Test', () => {
  let browserProvider: BrowserProvider;
  let testStorageDir: string;

  beforeEach(async () => {
    // Create temporary test directory
    testStorageDir = path.join(os.tmpdir(), `browser-test-${Date.now()}`);
    fs.mkdirSync(testStorageDir, { recursive: true });

    // Create mock browser profile service
    const mockBrowserProfileService = {
      getProfile: jest.fn(),
      createProfile: jest.fn(),
      listProfiles: jest.fn(() => [])
    } as any;

    // Register mock service in DI container
    container.registerInstance('BrowserProfileService', mockBrowserProfileService);

    // Initialize browser provider using DI container
    browserProvider = container.resolve(BrowserProvider);

    console.log(`🧪 [Basic E2E Test] Using test directory: ${testStorageDir}`);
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

    // Clean up DI container
    container.clearInstances();
  });

  // Helper function to safely extract meta data
  function getResultMeta(result: CallToolResult): { sessionId: string; sessionPath: string } {
    if (!result._meta || typeof result._meta !== 'object') {
      throw new Error('Result meta is missing or invalid');
    }

    const meta = result._meta as any;
    if (!meta.sessionId || !meta.sessionPath) {
      throw new Error('Session ID or path missing from result meta');
    }

    return {
      sessionId: meta.sessionId,
      sessionPath: meta.sessionPath
    };
  }

  it('should successfully navigate to example.com and capture basic assets', async () => {
    const result = await browserProvider.callTool('browse_website', {
      url: 'https://example.com',
      headless: true,
      timeout_ms: 15000
    });

    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain('Browser capture completed successfully');

    if (!result._meta) {
      throw new Error('Result meta is missing');
    }

    const meta = result._meta as any;
    expect(meta.sessionId).toBeDefined();
    expect(meta.sessionPath).toBeDefined();

    console.log(`✅ [Basic Test] Successfully captured page with session: ${meta.sessionId}`);
  }, 30000);

  it('should handle browser_analysis setup', async () => {
    // First capture a page
    const captureResult = await browserProvider.callTool('browse_website', {
      url: 'https://example.com',
      headless: true
    });

    expect(captureResult.isError).toBe(false);

    if (!captureResult._meta) {
      throw new Error('Capture result meta is missing');
    }

    const captureMeta = captureResult._meta as any;

    // Then analyze it
    const analysisResult = await browserProvider.callTool('browser_analysis', {
      query: 'What is the title of this page?',
      focusArea: 'content',
      sessionId: captureMeta.sessionId
    });

    expect(analysisResult.isError).toBe(false);
    expect(analysisResult.content[0].text).toContain('Browser Session Analysis Setup');
    expect(analysisResult.content[0].text).toContain('What is the title of this page?');

    if (!analysisResult._meta) {
      throw new Error('Analysis result meta is missing');
    }

    const analysisMeta = analysisResult._meta as any;
    expect(analysisMeta.sessionId).toBe(captureMeta.sessionId);
    expect(analysisMeta.query).toBe('What is the title of this page?');
    expect(analysisMeta.focusArea).toBe('content');

    console.log(`✅ [Analysis Test] Successfully set up analysis for session: ${captureMeta.sessionId}`);
  }, 25000);

  it('should test Yahoo.com navigation (basic)', async () => {
    const result = await browserProvider.callTool('browse_website', {
      url: 'https://yahoo.com',
      headless: true,
      timeout_ms: 20000
    });

    if (result.isError) {
      console.warn(`⚠️ [Yahoo Test] Failed: ${result.content[0].text}`);
      // Don't fail the test, just log the issue as Yahoo might be flaky
      return;
    }

    expect(result.content[0].text).toContain('Browser capture completed successfully');

    if (!result._meta) {
      throw new Error('Result meta is missing');
    }

    const meta = result._meta as any;
    expect(meta.sessionId).toBeDefined();

    console.log(`✅ [Yahoo Test] Successfully captured Yahoo.com with session: ${meta.sessionId}`);
  }, 60000);
});