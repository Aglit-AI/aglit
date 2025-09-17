import React, { useState } from 'react';

import { ExternalLink, Globe, Maximize2, Monitor, RefreshCw } from 'lucide-react';

import { api } from '../../services/api';

interface BrowserPreviewData {
  screenshot: string;
  visible: boolean;
  timestamp: string;
  sessionId?: string;
  chatId?: string;
}

interface BrowserPreviewProps {
  previewData: BrowserPreviewData;
}

export const BrowserPreview: React.FC<BrowserPreviewProps> = ({ previewData }) => {
  const [expanded, setExpanded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefreshScreenshot = async () => {
    setRefreshing(true);
    // TODO: Implement screenshot refresh via API call
    setTimeout(() => setRefreshing(false), 1000); // Placeholder animation
  };

  const handleOpenLiveBrowser = async () => {
    try {
      console.log('🌐 Opening live browser session...');

      // Determine which agent to use based on current session visibility
      const agentId = previewData.visible
        ? 'hidden-browser-launcher-visible'
        : 'hidden-browser-launcher';

      // Use the same URL that was already opened (we can extract this from the session if needed)
      // For now, we'll open to a generic page, but this could be enhanced to continue the exact session
      const defaultUrl = 'about:blank'; // This will create a browser session the user can navigate

      const result = await api.executeTool(
        'browse_website',
        {
          url: defaultUrl,
          sessionId: previewData.sessionId, // Reuse the same session if possible
          headless: false, // Force visible browser
          profileMode: 'existing', // Use existing profile for login persistence
        },
        'default-user',
        agentId,
        'browser-tools'
      );

      console.log('✅ Live browser session opened:', result);

      // Optional: Show a toast notification
      // You could add a toast component here to show success
    } catch (error) {
      console.error('❌ Failed to open live browser session:', error);
      // Fallback to alert for error
      alert(
        `Failed to open live browser: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  };

  const handleExpandToWindow = () => {
    // Create a new window to show the browser preview
    const newWindow = window.open(
      '',
      '_blank',
      'width=1200,height=800,scrollbars=yes,resizable=yes'
    );
    if (newWindow) {
      newWindow.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>Browser Preview - ${new Date(previewData.timestamp).toLocaleTimeString()}</title>
          <style>
            body { 
              margin: 0; 
              padding: 20px; 
              font-family: Arial, sans-serif; 
              background: #f5f5f5;
            }
            .preview-container { 
              background: white; 
              border-radius: 8px; 
              padding: 20px; 
              box-shadow: 0 2px 10px rgba(0,0,0,0.1);
            }
            .header {
              display: flex;
              align-items: center;
              gap: 10px;
              margin-bottom: 20px;
              padding-bottom: 10px;
              border-bottom: 1px solid #eee;
            }
            .status-indicator {
              width: 12px;
              height: 12px;
              border-radius: 50%;
              background: ${previewData.visible ? '#10b981' : '#ef4444'};
            }
            img { 
              max-width: 100%; 
              height: auto; 
              border: 1px solid #ddd; 
              border-radius: 4px;
            }
          </style>
        </head>
        <body>
          <div class="preview-container">
            <div class="header">
              <div class="status-indicator"></div>
              <h2>Browser Preview</h2>
              <span style="color: #666; margin-left: auto;">
                ${previewData.visible ? 'Visible' : 'Headless'} • 
                ${new Date(previewData.timestamp).toLocaleString()}
              </span>
            </div>
            <img src="data:image/png;base64,${previewData.screenshot}" alt="Browser Screenshot" />
          </div>
        </body>
        </html>
      `);
      newWindow.document.close();
    }
  };

  return (
    <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 my-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Monitor size={16} className="text-gray-600" />
          <span className="text-sm font-medium text-gray-700">Browser Preview</span>
          <div
            className={`w-2 h-2 rounded-full ${previewData.visible ? 'bg-green-500' : 'bg-red-500'}`}
          ></div>
          <span className="text-xs text-gray-500">
            {previewData.visible ? 'Visible' : 'Headless'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleRefreshScreenshot}
            disabled={refreshing}
            className="flex items-center gap-1 px-2 py-1 text-xs bg-gray-100 hover:bg-gray-200 rounded transition-colors disabled:opacity-50"
            title="Refresh screenshot"
          >
            <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
            Refresh
          </button>
          <button
            onClick={() => setExpanded(!expanded)}
            className="flex items-center gap-1 px-2 py-1 text-xs bg-gray-100 hover:bg-gray-200 rounded transition-colors"
          >
            <Maximize2 size={12} />
            {expanded ? 'Collapse' : 'Expand'}
          </button>
          <button
            onClick={handleExpandToWindow}
            className="flex items-center gap-1 px-2 py-1 text-xs bg-blue-100 hover:bg-blue-200 text-blue-700 rounded transition-colors"
          >
            <ExternalLink size={12} />
            Open in Window
          </button>
          <button
            onClick={handleOpenLiveBrowser}
            className="flex items-center gap-1 px-2 py-1 text-xs bg-green-100 hover:bg-green-200 text-green-700 rounded transition-colors"
            title="Open live browser session"
          >
            <Globe size={12} />
            Live Browser
          </button>
        </div>
      </div>

      <div className="text-xs text-gray-500 mb-2 space-y-1">
        <div>Captured: {new Date(previewData.timestamp).toLocaleString()}</div>
        {previewData.sessionId && (
          <div>
            Session: {previewData.sessionId.split('-').slice(-1)[0]}{' '}
            {previewData.chatId && `(${previewData.chatId})`}
          </div>
        )}
      </div>

      {/* Preview Image */}
      <div
        className={`transition-all duration-300 ${expanded ? 'max-h-screen' : 'max-h-64'} overflow-hidden`}
      >
        <img
          src={`data:image/png;base64,${previewData.screenshot}`}
          alt="Browser Screenshot"
          className="w-full h-auto border border-gray-300 rounded cursor-pointer hover:border-gray-400 transition-colors"
          onClick={() => setExpanded(!expanded)}
        />
      </div>

      {!expanded && (
        <div className="text-center mt-2">
          <button
            onClick={() => setExpanded(true)}
            className="text-xs text-gray-500 hover:text-gray-700 transition-colors"
          >
            Click to expand full screenshot
          </button>
        </div>
      )}
    </div>
  );
};
