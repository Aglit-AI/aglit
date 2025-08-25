import { singleton, inject } from 'tsyringe';
import { BrowserView, BrowserWindow } from 'electron';

export interface TabInfo {
  id: string;
  browserView: BrowserView;
  title?: string;
  favicon?: string;
  url?: string;
  cdpEndpoint?: string | null;
}

@singleton()
export class BrowserManager {
  private tabs = new Map<string, TabInfo>();
  private currentTabId: string | null = null;
  private mainWindow: BrowserWindow | null = null;
  private isAssistantExpanded = true;

  constructor() {
    // MainWindow will be injected via setMainWindow method
  }

  setMainWindow(mainWindow: BrowserWindow) {
    this.mainWindow = mainWindow;
  }

  createTab(url: string): string {
    console.log(`🔧 Creating new tab with URL: ${url}`);
    console.log(`🔧 URL type: ${typeof url}, length: ${url.length}`);
    
    const tabId = Date.now().toString();
    const browserView = this.createBrowserView(tabId);
    
    // Register listeners so renderer gets title/favicon/url updates
    this.setupTabListeners(tabId, browserView);
    
    console.log(`🔧 About to load URL: ${url}`);
    browserView.webContents.loadURL(url);
    
    // Get the CDP endpoint for this browser view
    const cdpEndpoint = this.getCDPEndpointForBrowserView(browserView);
    
    const tabInfo: TabInfo = {
      id: tabId,
      browserView,
      url,
      cdpEndpoint
    };
    
    this.tabs.set(tabId, tabInfo);
    console.log(`🔧 Setting first tab as current: ${tabId}`);
    this.switchToTab(tabId);
    console.log(`Created tab ${tabId} with URL: ${url}, CDP endpoint: ${cdpEndpoint}`);
    return tabId;
  }

  private createBrowserView(tabId: string): BrowserView {
    const browserView = new BrowserView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: process.env.NODE_ENV === 'development' ? false : true,
        allowRunningInsecureContent: process.env.NODE_ENV === 'development' ? true : false,
        images: true,
        javascript: true,
        webgl: true,
        plugins: true,
        experimentalFeatures: false,
        partition: `persist:browser-xyz-tab-${tabId}`
      }
    });
    
    // Enable CDP debugging for Playwright MCP integration
    browserView.webContents.debugger.attach('1.3');
    
    browserView.setAutoResize({ width: false, height: false });
    
    // Set a standard Chrome user agent
    try {
      browserView.webContents.setUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 13_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      );
    } catch {}
    
    this.configureSession(browserView);
    this.setupNetworkLogging(browserView);
    
    return browserView;
  }

  private configureSession(browserView: BrowserView) {
    browserView.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
      const allowedPermissions = ['media', 'geolocation', 'notifications', 'fullscreen'];
      if (allowedPermissions.includes(permission)) {
        callback(true);
      } else {
        callback(false);
      }
    });
  }

  private setupNetworkLogging(browserView: BrowserView) {
    browserView.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
      console.log(`❌ BrowserView failed to load: ${validatedURL} (${errorCode}: ${errorDescription})`);
    });
    
    browserView.webContents.on('did-fail-provisional-load', (event, errorCode, errorDescription, validatedURL) => {
      console.log(`❌ BrowserView failed provisional load: ${validatedURL} (${errorCode}: ${errorDescription})`);
    });
    
    browserView.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      // Silently handle requests
      callback({});
    });
    
    browserView.webContents.session.webRequest.onErrorOccurred((details) => {
      // Silently handle errors
    });
    
    // Silently handle responses
    browserView.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      callback({});
    });
  }

  private setupTabListeners(tabId: string, browserView: BrowserView) {
    browserView.webContents.on('page-title-updated', (event, title) => {
      console.log(`Tab ${tabId} title updated:`, title);
      this.mainWindow?.webContents.send('tab-title-updated', { tabId, title });
    });
    
    browserView.webContents.on('page-favicon-updated', (event, favicons) => {
      console.log(`Tab ${tabId} favicon updated:`, favicons[0]);
      this.mainWindow?.webContents.send('tab-favicon-updated', { tabId, favicon: favicons[0] });
    });
    
    browserView.webContents.on('did-start-loading', () => {
      console.log(`Tab ${tabId} started loading`);
      this.mainWindow?.webContents.send('tab-loading', { tabId, isLoading: true });
    });
    
    browserView.webContents.on('did-navigate', (event, navigationUrl) => {
      console.log(`Tab ${tabId} navigated to: ${navigationUrl}`);
      this.mainWindow?.webContents.send('tab-url-updated', { tabId, url: navigationUrl });
    });
    
    browserView.webContents.on('did-finish-load', () => {
      console.log(`Tab ${tabId} finished loading`);
      const currentUrl = browserView.webContents.getURL();
      this.mainWindow?.webContents.send('tab-url-updated', { tabId, url: currentUrl });
      this.mainWindow?.webContents.send('tab-loading', { tabId, isLoading: false });
    });
    
    // Prevent new windows from opening - force navigation in the same tab
    browserView.webContents.setWindowOpenHandler(({ url }) => {
      console.log(`🔄 Preventing window open, navigating in same tab: ${url}`);
      // Navigate in the same tab instead of opening a new window
      browserView.webContents.loadURL(url);
      return { action: 'deny' };
    });
    
    // Handle target="_blank" links by navigating in the same tab
    browserView.webContents.on('will-navigate', (event, navigationUrl) => {
      console.log(`🔄 Navigation detected: ${navigationUrl}`);
      // Allow normal navigation in the same tab
    });
  }

  switchToTab(tabId: string): boolean {
    const targetView = this.tabs.get(tabId);
    if (!targetView) {
      console.log(`switchToTab: Tab ${tabId} not found`);
      return false;
    }
    
    if (this.currentTabId === tabId) {
      console.log(`switchToTab: Already on tab ${tabId}`);
      return true;
    }
    
    console.log(`🔧 Switching from tab ${this.currentTabId} to tab ${tabId}`);
    console.log(`🔧 Target view URL: ${targetView.url}`);
    
    if (!this.mainWindow) {
      console.log(`switchToTab: No main window available`);
      return false;
    }
    
    // Remove all browser views first to ensure clean state
    this.tabs.forEach((tab) => {
      try {
        this.mainWindow!.removeBrowserView(tab.browserView);
      } catch (error) {
        // Ignore errors if browser view is not attached
        console.log(`Note: Could not remove browser view for tab ${tab.id}:`, error);
      }
    });
    
    // Update current tab ID
    this.currentTabId = tabId;
    
    // Add only the target browser view
    console.log(`🔧 Adding target browser view for tab: ${tabId}`);
    this.mainWindow.addBrowserView(targetView.browserView);
    
    // Update bounds for the new browser view
    this.updateBrowserViewBounds();
    
    // Force the browser view to be visible and focused
    console.log(`🔧 Browser view bounds set for tab: ${tabId}`);
    targetView.browserView.setBounds(targetView.browserView.getBounds());
    
    // Ensure the browser view is focused
    targetView.browserView.webContents.focus();
    
    // Log the actual URL of the browser view to verify it matches
    const actualURL = targetView.browserView.webContents.getURL();
    console.log(`🔧 Browser view actual URL: ${actualURL}`);
    console.log(`🔧 Tab stored URL: ${targetView.url}`);
    
    // Verify only one browser view is attached
    const attachedViews = this.mainWindow.getBrowserViews();
    console.log(`🔧 Number of attached browser views: ${attachedViews.length}`);
    if (attachedViews.length > 1) {
      console.warn(`⚠️ Multiple browser views attached! Removing extras...`);
      attachedViews.forEach((view, index) => {
        if (index > 0) {
          console.log(`🔧 Removing extra browser view ${index}`);
          this.mainWindow!.removeBrowserView(view);
        }
      });
    }
    
    console.log(`✅ Switched to tab: ${tabId}`);
    return true;
  }

  closeTab(tabId: string): boolean {
    const tabInfo = this.tabs.get(tabId);
    if (!tabInfo) return false;
    
    if (this.mainWindow) {
      this.mainWindow.removeBrowserView(tabInfo.browserView);
    }
    this.tabs.delete(tabId);
    
    if (this.currentTabId === tabId) {
      const remainingTabs = Array.from(this.tabs.keys());
      if (remainingTabs.length > 0) {
        this.switchToTab(remainingTabs[0]);
      } else {
        this.currentTabId = null;
      }
    }
    
    console.log(`Closed tab: ${tabId}`);
    return true;
  }

    getCurrentTab(): TabInfo | null {
    if (!this.currentTabId) return null;
    return this.tabs.get(this.currentTabId) || null;
  }

  getCDPEndpointForBrowserView(browserView: BrowserView): string | null {
    try {
      console.log('🔧 Getting CDP endpoint for specific browser view...');
      
      // Check if debugger is attached
      if (!browserView.webContents.debugger.isAttached()) {
        console.log('⚠️ Debugger not attached to browser view, attempting to attach...');
        try {
          browserView.webContents.debugger.attach('1.3');
          console.log('✅ Debugger attached successfully');
        } catch (attachError) {
          console.error('❌ Failed to attach debugger:', attachError);
          return null;
        }
      }
      
      // Get the WebContents ID for this specific browser view
      const webContentsId = browserView.webContents.id;
      console.log(`🔧 BrowserView WebContents ID: ${webContentsId}`);
      
      // For Electron, we need to use the actual CDP endpoint
      // Try to get it from the debugger
      try {
        const cdpEndpoint = `ws://localhost:${process.env.ELECTRON_DEBUG_PORT || '9222'}/devtools/page/${webContentsId}`;
        console.log(`🔧 CDP endpoint for browser view: ${cdpEndpoint}`);
        return cdpEndpoint;
      } catch (error) {
        console.error('❌ Failed to construct CDP endpoint:', error);
        return null;
      }
    } catch (error) {
      console.error('Failed to get CDP endpoint for browser view:', error);
      return null;
    }
  }

  getCDPEndpoint(tabId?: string): string | null {
    const targetTab = tabId ? this.getTab(tabId) : this.getCurrentTab();
    if (!targetTab) return null;
    
    // Return the stored CDP endpoint for this tab
    return targetTab.cdpEndpoint || null;
  }

    getTab(tabId: string): TabInfo | null {
    return this.tabs.get(tabId) || null;
  }

  getAllTabs(): TabInfo[] {
    return Array.from(this.tabs.values());
  }

  updateAssistantExpanded(expanded: boolean) {
    this.isAssistantExpanded = expanded;
    this.updateBrowserViewBounds();
  }

  private updateBrowserViewBounds() {
    const currentTab = this.getCurrentTab();
    if (!currentTab || !this.mainWindow) {
      console.log('🔧 updateBrowserViewBounds: No current tab or main window');
      return;
    }
    
    const contentBounds = this.mainWindow.getContentBounds();
    const sidebarWidth = this.isAssistantExpanded ? 361 : 0;
    const toolbarHeight = 89;
    
    const availableWidth = Math.max(200, contentBounds.width - sidebarWidth);
    const availableHeight = Math.max(100, contentBounds.height - toolbarHeight);
    
    const newBounds = { 
      x: 0, 
      y: toolbarHeight,
      width: availableWidth, 
      height: availableHeight
    };
    
    if (newBounds.width <= 0 || newBounds.height <= 0) {
      console.warn('Invalid bounds calculated:', newBounds);
      return;
    }
    
    console.log(`🔧 Setting browser view bounds for tab ${currentTab.id}:`, newBounds);
    currentTab.browserView.setBounds(newBounds);
  }

  async loadURL(tabId: string, url: string): Promise<boolean> {
    const tabInfo = this.tabs.get(tabId);
    if (!tabInfo) return false;
    
    try {
      // If the target tab is not the current tab, switch to it first
      if (this.currentTabId !== tabId) {
        console.log(`🔧 Switching to tab ${tabId} before loading URL`);
        this.switchToTab(tabId);
      }
      
      await tabInfo.browserView.webContents.loadURL(url);
      return true;
    } catch (error) {
      console.error('Error loading URL:', error);
      return false;
    }
  }

  goBack(tabId: string): boolean {
    const tabInfo = this.tabs.get(tabId);
    if (!tabInfo || !tabInfo.browserView.webContents.canGoBack()) return false;
    
    tabInfo.browserView.webContents.goBack();
    return true;
  }

  goForward(tabId: string): boolean {
    const tabInfo = this.tabs.get(tabId);
    if (!tabInfo || !tabInfo.browserView.webContents.canGoForward()) return false;
    
    tabInfo.browserView.webContents.goForward();
    return true;
  }

  reload(tabId: string): boolean {
    const tabInfo = this.tabs.get(tabId);
    if (!tabInfo) return false;
    
    tabInfo.browserView.webContents.reload();
    return true;
  }

  getCurrentURL(tabId: string): string | null {
    const tabInfo = this.tabs.get(tabId);
    if (!tabInfo) return null;
    
    try {
      return tabInfo.browserView.webContents.getURL();
    } catch (error) {
      console.error('Error getting current URL:', error);
      return null;
    }
  }

  clearCache(tabId: string): void {
    const tabInfo = this.tabs.get(tabId);
    if (!tabInfo) return;
    
    try {
      console.log(`🧹 Clearing cache for tab ${tabId}`);
      tabInfo.browserView.webContents.session.clearCache();
      tabInfo.browserView.webContents.session.clearStorageData();
      console.log(`✅ Cache cleared for tab ${tabId}`);
    } catch (error) {
      console.error('Error clearing cache:', error);
    }
  }

  forceReload(tabId: string): void {
    const tabInfo = this.tabs.get(tabId);
    if (!tabInfo) return;
    
    try {
      console.log(`🔄 Force reloading tab ${tabId}`);
      const currentURL = tabInfo.browserView.webContents.getURL();
      tabInfo.browserView.webContents.loadURL(currentURL, { extraHeaders: 'pragma: no-cache\n' });
      console.log(`✅ Force reloaded tab ${tabId} with URL: ${currentURL}`);
    } catch (error) {
      console.error('Error force reloading:', error);
    }
  }

  // Debug method to help understand browser view state
  debugBrowserViewState(): void {
    console.log('🔍 Browser View Debug Info:');
    console.log(`  - Total tabs: ${this.tabs.size}`);
    console.log(`  - Current tab ID: ${this.currentTabId}`);
    console.log(`  - Main window exists: ${!!this.mainWindow}`);
    console.log(`  - Assistant expanded: ${this.isAssistantExpanded}`);
    
    if (this.mainWindow) {
      const contentBounds = this.mainWindow.getContentBounds();
      console.log(`  - Main window bounds:`, contentBounds);
    }
    
    this.tabs.forEach((tab, tabId) => {
      console.log(`  - Tab ${tabId}:`);
      console.log(`    - URL: ${tab.url}`);
      console.log(`    - CDP endpoint: ${tab.cdpEndpoint}`);
      console.log(`    - Is current: ${tabId === this.currentTabId}`);
    });
  }
}
