import { BrowserAnalyzeTool } from '../../src/tools/providers/browser/tools/browser-analyze';

describe('Browser Yahoo Analysis E2E Test', () => {
  let browserAnalyzeTool: BrowserAnalyzeTool;

  beforeAll(() => {
    browserAnalyzeTool = new BrowserAnalyzeTool();
  });

  it('should browse to Yahoo and analyze top 5 trending articles', async () => {
    console.log('🧪 Testing Yahoo trending articles analysis...');

    const result = await browserAnalyzeTool.execute({
      query: 'What are the top 5 trending articles on Yahoo? List the headlines and provide a brief summary of what each article is about.',
      sessionId: 'test-yahoo-session',
      headless: false // This should open a terminal window
    });

    // Poll the PTY output every 10 seconds to check for expected content
    let outputFound = false;
    const maxChecks = 12; // 2 minutes total (12 * 10 seconds)
    let checkCount = 0;

    while (!outputFound && checkCount < maxChecks) {
      await new Promise(resolve => setTimeout(resolve, 10000)); // Wait 10 seconds
      checkCount++;

      console.log(`🔍 Checking PTY output (attempt ${checkCount}/${maxChecks})...`);

      // Check if the result content contains expected Yahoo article analysis
      const responseText = result.content?.[0]?.text || '';

      // Look for indicators that analysis was successful
      if (responseText.includes('articles') ||
          responseText.includes('headlines') ||
          responseText.includes('Yahoo') ||
          responseText.includes('trending') ||
          responseText.length > 200) {
        outputFound = true;
        console.log('✅ Expected content found in PTY output!');
        break;
      }

      console.log(`⏳ No expected content yet, waiting 10 more seconds... (${responseText.substring(0, 100)}...)`);
    }

    console.log('✅ Yahoo analysis completed');
    console.log('📊 Result:', {
      isError: result.isError,
      hasContent: result.content && result.content.length > 0,
      contentPreview: result.content?.[0]?.text?.substring(0, 200) + '...',
      outputFound
    });

    // Verify result structure
    expect(result).toBeDefined();
    expect(result.content).toBeDefined();
    expect(Array.isArray(result.content)).toBe(true);
    expect(result.isError).toBe(false);

    // Verify we got some content about Yahoo articles
    const responseText = result.content?.[0]?.text || '';
    expect(responseText.length).toBeGreaterThan(100);
    expect(outputFound).toBe(true); // Ensure we found expected content

  }, 180000); // 3 minute timeout for full browser automation + LLM analysis
});