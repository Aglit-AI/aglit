require('reflect-metadata');
const { container } = require('tsyringe');
const { BrowserProvider } = require('./dist/tools/providers/browser/browser-provider');
const path = require('path');

async function manualBrowserTestPersistent() {
  console.log('🧪 Starting manual browser test (persistent)...');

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

    // Test 1: Browse a website and capture assets
    console.log('\n🌐 Testing browse_website with example.com...');
    const browseResult = await browserProvider.callTool('browse_website', {
      url: 'https://example.com',
      headless: true,
      timeout_ms: 15000
    });

    if (browseResult.isError) {
      console.error('❌ Browse failed:', browseResult.content[0].text);
      return;
    }

    console.log('✅ Browse succeeded!');
    console.log('📄 Result summary:', browseResult.content[0].text.substring(0, 200) + '...');

    const sessionPath = browseResult._meta.sessionPath;
    const capturePath = browseResult._meta.capturePath;

    console.log('\n📁 Session preserved at:', sessionPath);
    console.log('📁 Capture folder:', capturePath);

    // DON'T cleanup so we can examine the files
    console.log('\n🔍 Session data preserved for analysis');

  } catch (error) {
    console.error('❌ Test failed with error:', error);
  }
}

// Run the test
manualBrowserTestPersistent().then(() => {
  console.log('🏁 Manual test completed - session data preserved');
  process.exit(0);
}).catch(error => {
  console.error('💥 Test crashed:', error);
  process.exit(1);
});
