import React, { useState } from 'react';
import { Monitor, Maximize2, ExternalLink } from 'lucide-react';

interface BrowserPreviewData {
  screenshot: string;
  visible: boolean;
  timestamp: string;
}

interface BrowserPreviewProps {
  previewData: BrowserPreviewData;
}

export const BrowserPreview: React.FC<BrowserPreviewProps> = ({ previewData }) => {
  const [expanded, setExpanded] = useState(false);

  const handleExpandToWindow = () => {
    // Create a new window to show the browser preview
    const newWindow = window.open('', '_blank', 'width=1200,height=800,scrollbars=yes,resizable=yes');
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
          <div className={`w-2 h-2 rounded-full ${previewData.visible ? 'bg-green-500' : 'bg-red-500'}`}></div>
          <span className="text-xs text-gray-500">
            {previewData.visible ? 'Visible' : 'Headless'}
          </span>
        </div>
        
        <div className="flex items-center gap-2">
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
        </div>
      </div>

      <div className="text-xs text-gray-500 mb-2">
        Captured: {new Date(previewData.timestamp).toLocaleString()}
      </div>

      {/* Preview Image */}
      <div className={`transition-all duration-300 ${expanded ? 'max-h-screen' : 'max-h-64'} overflow-hidden`}>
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