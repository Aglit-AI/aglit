require('reflect-metadata');
const { container } = require('tsyringe');
const { BrowserProvider } = require('./dist/tools/providers/browser/browser-provider');
const path = require('path');

async function manualBrowserTest() {
  console.log('🧪 Starting manual browser test...');

  try {
    // Create mock browser profile service
    const mockBrowserProfileService = {
      getProfile: () => Promise.resolve(null),
      createProfile: () => Promise.resolve({}),
      listProfiles: () => Promise.resolve([])
    };

    // Register mock service in DI container
    container.registerInstance('BrowserProfileService', mockBrowserProfileService);
    container.registerInstance('SessionManager', {
      getSessionPath: (_agentId, _sessionId) => path.join(process.cwd(), '.manual-session'),
      initializeSession: async () => path.join(process.cwd(), '.manual-session'),
    });

    // Initialize browser provider
    const browserProvider = container.resolve(BrowserProvider);

    console.log('✅ BrowserProvider initialized successfully');
    console.log('📋 Available tools:', browserProvider.getAvailableTools().map(t => t.name));

    const testSessionId = 'manual-browser-test-session';
    const sessionContext = {
      sessionId: testSessionId,
      agentId: 'manual-browser-agent'
    };

    // Test 1: Browse a website and capture assets
    console.log('\n🌐 Testing browse_website with example.com...');
    const browseResult = await browserProvider.callTool('browse_website', {
      url: 'https://example.com',
      headless: true,
      timeout_ms: 15000
    }, sessionContext);

    if (browseResult.isError) {
      console.error('❌ Browse failed:', browseResult.content[0].text);
      return;
    }

    console.log('✅ Browse succeeded!');
    console.log('📄 Result:', browseResult.content[0].text);
    console.log('🗂️ Session metadata:', browseResult._meta);

    // Test 2: Analyze the captured data
    console.log('\n🔍 Testing browser_analysis...');
    const analysisResult = await browserProvider.callTool('browser_analysis', {
      query: 'What is the title and main content of this page? What assets were captured?',
      focusArea: 'content'
    }, sessionContext);

    if (analysisResult.isError) {
      console.error('❌ Analysis failed:', analysisResult.content[0].text);
    } else {
      console.log('✅ Analysis succeeded!');
      console.log('📊 Analysis result:', analysisResult.content[0].text);
    }

    // Cleanup
    await browserProvider.cleanup();
    console.log('\n🧹 Cleanup completed');

  } catch (error) {
    console.error('❌ Test failed with error:', error);
  }
}

// Run the test
manualBrowserTest().then(() => {
  console.log('🏁 Manual test completed');
  process.exit(0);
}).catch(error => {
  console.error('💥 Test crashed:', error);
  process.exit(1);
});
