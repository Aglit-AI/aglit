import React, { useState, useEffect, useRef } from 'react';
import { ArrowLeft, Play, Square, Save, Circle } from 'lucide-react';
import { Toolbar } from '../components/Toolbar';
import { Provider } from '../components/types';

interface Tab {
  id: string;
  title: string;
  url: string;
  favicon?: string;
  isLoading: boolean;
  isSecure: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

interface BrowserAutomationPageProps {
  onNavigate?: (view: string) => void;
  className?: string;
}

export function BrowserAutomationPage({ onNavigate, className = "" }: BrowserAutomationPageProps) {
  const [isRecording, setIsRecording] = useState(false);
  const [browserUrl, setBrowserUrl] = useState('https://www.google.com');
  const [browserViewId, setBrowserViewId] = useState<string | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([
    {
      id: '1',
      title: 'Google',
      url: 'https://www.google.com',
      isLoading: false,
      isSecure: true,
      canGoBack: false,
      canGoForward: false,
    }
  ]);
  const [activeTabId, setActiveTabId] = useState('1');
  const browserContainerRef = useRef<HTMLDivElement>(null);

  const activeTab = tabs.find(tab => tab.id === activeTabId) || null;

  // Initialize browser view when component mounts
  useEffect(() => {
    const initializeBrowserView = async () => {
      try {
        console.log('🔧 Initializing browser view...');
        console.log('window.electronAPI available:', !!window.electronAPI);
        console.log('window.electronAPI.createBrowserView available:', !!window.electronAPI?.createBrowserView);
        
        // Check if Electron API is available
        if (window.electronAPI?.createBrowserView) {
          console.log('✅ Creating browser view with URL:', browserUrl);
          const viewId = await window.electronAPI.createBrowserView({
            url: browserUrl,
            bounds: { x: 0, y: 0, width: 800, height: 600 }
          });
          console.log('✅ Browser view created with ID:', viewId);
          setBrowserViewId(viewId);
        } else {
          console.log('❌ Electron API not available, using fallback mode');
          console.log('Available methods:', Object.keys(window.electronAPI || {}));
          // Set a timeout to simulate browser view creation
          setTimeout(() => {
            setBrowserViewId('fallback');
          }, 1000);
        }
      } catch (error) {
        console.error('❌ Failed to create browser view:', error);
        // Fallback mode
        setTimeout(() => {
          setBrowserViewId('fallback');
        }, 1000);
      }
    };

    initializeBrowserView();

    // Cleanup on unmount - this is crucial for hiding the BrowserView
    return () => {
      if (browserViewId && browserViewId !== 'fallback' && window.electronAPI?.destroyBrowserView) {
        console.log('🧹 Cleaning up browser view:', browserViewId);
        try {
          window.electronAPI.destroyBrowserView(browserViewId);
          console.log('✅ Browser view destroyed successfully');
        } catch (error) {
          console.error('❌ Failed to destroy browser view:', error);
        }
      }
    };
  }, []);

  // Additional cleanup effect to ensure BrowserView is destroyed when component unmounts
  useEffect(() => {
    return () => {
      // This ensures cleanup even if the first effect's cleanup doesn't run
      if (browserViewId && browserViewId !== 'fallback' && window.electronAPI?.destroyBrowserView) {
        console.log('🧹 Final cleanup - destroying browser view:', browserViewId);
        try {
          window.electronAPI.destroyBrowserView(browserViewId);
          console.log('✅ Final browser view cleanup successful');
        } catch (error) {
          console.error('❌ Final cleanup failed:', error);
        }
      }
    };
  }, [browserViewId]);

  // Update browser view bounds when container size changes
  useEffect(() => {
    if (browserContainerRef.current && browserViewId && browserViewId !== 'fallback') {
      const updateBounds = () => {
        const rect = browserContainerRef.current?.getBoundingClientRect();
        console.log('📐 Updating browser view bounds:', rect);
        if (rect && window.electronAPI?.setBrowserViewBounds) {
          // Calculate bounds relative to the main window
          // The toolbar height is approximately 88px (10px tabs + 12px toolbar + some padding)
          const toolbarHeight = 88;
          const bounds = {
            x: Math.round(rect.x),
            y: Math.round(rect.y + toolbarHeight), // Add toolbar height to y position
            width: Math.round(rect.width),
            height: Math.round(rect.height - toolbarHeight) // Subtract toolbar height from height
          };
          console.log('📐 Setting bounds:', bounds);
          window.electronAPI.setBrowserViewBounds(browserViewId, bounds);
        } else {
          console.log('❌ Cannot update bounds - missing rect or API');
        }
      };

      // Initial update with a small delay to ensure layout is stable
      const initialTimeout = setTimeout(updateBounds, 100);
      
      // Update on window resize
      window.addEventListener('resize', updateBounds);
      
      // Update when the component layout changes
      const resizeObserver = new ResizeObserver(updateBounds);
      if (browserContainerRef.current) {
        resizeObserver.observe(browserContainerRef.current);
      }
      
      return () => {
        clearTimeout(initialTimeout);
        window.removeEventListener('resize', updateBounds);
        resizeObserver.disconnect();
      };
    }
  }, [browserViewId]);

  const handleNavigate = async (url: string) => {
    console.log('🧭 Navigating to URL:', url);
    setBrowserUrl(url);
    
    // Update active tab
    setTabs(prev => prev.map(tab => 
      tab.id === activeTabId 
        ? { ...tab, url, isLoading: true }
        : tab
    ));

    if (browserViewId && browserViewId !== 'fallback' && window.electronAPI?.loadURL) {
      try {
        console.log('✅ Loading URL in browser view:', url);
        await window.electronAPI.loadURL(browserViewId, url);
        console.log('✅ URL loaded successfully');
        // Update tab after successful navigation
        setTabs(prev => prev.map(tab => 
          tab.id === activeTabId 
            ? { ...tab, url, isLoading: false, title: url }
            : tab
        ));
      } catch (error) {
        console.error('❌ Failed to navigate:', error);
        setTabs(prev => prev.map(tab => 
          tab.id === activeTabId 
            ? { ...tab, isLoading: false }
            : tab
        ));
      }
    } else {
      console.log('❌ Cannot navigate - using fallback mode');
      // Fallback mode - simulate navigation
      setTimeout(() => {
        setTabs(prev => prev.map(tab => 
          tab.id === activeTabId 
            ? { ...tab, url, isLoading: false, title: url }
            : tab
        ));
      }, 1000);
    }
  };

  const handleGoBack = () => {
    console.log('Go back');
    // Implement back navigation
  };

  const handleGoForward = () => {
    console.log('Go forward');
    // Implement forward navigation
  };

  const handleReload = () => {
    handleNavigate(browserUrl);
  };

  const handleStop = () => {
    setTabs(prev => prev.map(tab => 
      tab.id === activeTabId 
        ? { ...tab, isLoading: false }
        : tab
    ));
  };

  const handleBookmark = () => {
    console.log('Bookmark page');
  };

  const handleTabActivate = (tabId: string) => {
    setActiveTabId(tabId);
    const tab = tabs.find(t => t.id === tabId);
    if (tab) {
      setBrowserUrl(tab.url);
    }
  };

  const handleTabCreate = () => {
    const newTab: Tab = {
      id: Date.now().toString(),
      title: 'New Tab',
      url: 'https://www.google.com',
      isLoading: false,
      isSecure: true,
      canGoBack: false,
      canGoForward: false,
    };
    setTabs(prev => [...prev, newTab]);
    setActiveTabId(newTab.id);
    setBrowserUrl(newTab.url);
  };

  const handleTabClose = (tabId: string) => {
    if (tabs.length > 1) {
      setTabs(prev => prev.filter(tab => tab.id !== tabId));
      if (activeTabId === tabId) {
        const remainingTabs = tabs.filter(tab => tab.id !== tabId);
        setActiveTabId(remainingTabs[0].id);
        setBrowserUrl(remainingTabs[0].url);
      }
    }
  };

  const handleSaveTool = () => {
    console.log('Saving browser automation tool...');
    // Here you would save the tool configuration
  };

  const handleStartRecording = () => {
    setIsRecording(true);
    console.log('Starting Playwright recording...');
    // Here you would start Playwright recording
  };

  const handleStopRecording = () => {
    setIsRecording(false);
    console.log('Stopping Playwright recording...');
    // Here you would stop Playwright recording
  };

  return (
    <div className={`h-screen flex flex-col ${className}`}>
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b border-[#2b2b2e] bg-[#141418]">
        <div className="flex items-center gap-3">
          <button
            onClick={() => onNavigate?.('tools')}
            className="flex items-center gap-2 text-zinc-400 hover:text-zinc-300 transition-colors"
          >
            <ArrowLeft size={16} />
            Back to Tools
          </button>
          <span className="text-zinc-600">/</span>
          <span className="text-white font-medium">Browser Action Recorder</span>
        </div>
        
        <div className="flex items-center gap-2">
          <button
            onClick={isRecording ? handleStopRecording : handleStartRecording}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
              isRecording 
                ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30' 
                : 'bg-[#2a2a2d] text-zinc-300 hover:bg-[#3a3a3d]'
            }`}
          >
            {isRecording ? <Square size={14} /> : <Circle size={14} />}
            {isRecording ? 'Stop Recording' : 'Start Recording'}
          </button>
          
          <button
            onClick={handleSaveTool}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2a] transition-colors text-sm font-medium"
          >
            <Save size={14} />
            Save Tool
          </button>
        </div>
      </div>

      {/* Browser Window - Full Screen */}
      <div className="flex-1 flex flex-col bg-white">
        {/* Toolbar */}
        <Toolbar
          tabs={tabs}
          activeTab={activeTab}
          activeTabId={activeTabId}
          onTabActivate={handleTabActivate}
          onTabCreate={handleTabCreate}
          onTabClose={handleTabClose}
          onNavigate={handleNavigate}
          onGoBack={handleGoBack}
          onGoForward={handleGoForward}
          onReload={handleReload}
          onStop={handleStop}
          onBookmark={handleBookmark}
        />
        
        {/* Browser Content Container - Full Height */}
        <div 
          ref={browserContainerRef}
          className="flex-1 bg-white relative"
        >
          {!browserViewId ? (
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-center text-gray-500">
                <div className="text-4xl mb-4">🌐</div>
                <div className="text-lg font-medium mb-2">Loading Chromium Browser...</div>
                <div className="text-sm">Initializing browser view for recording</div>
              </div>
            </div>
          ) : (
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-center text-gray-500">
                <div className="text-4xl mb-4">🌐</div>
                <div className="text-lg font-medium mb-2">
                  {browserViewId === 'fallback' ? 'Browser Simulation' : 'Chromium Browser Active'}
                </div>
                <div className="text-sm">
                  {browserViewId === 'fallback' 
                    ? 'Electron API not available - using simulation mode' 
                    : 'Ready for Playwright recording'
                  }
                </div>
                <div className="text-xs mt-2 text-gray-400">
                  URL: {browserUrl}
                </div>
                <div className="text-xs mt-1 text-gray-400">
                  {isRecording ? 'Recording browser actions...' : 'Click "Start Recording" to begin'}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
