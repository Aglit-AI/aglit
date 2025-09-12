import React, { useEffect, useRef, useState } from 'react';
import api from '../../services/api';

interface BrowserViewProps {
  viewId?: string;
  url?: string;
  isActive?: boolean;
  onLoad?: () => void;
  className?: string;
  onTextSelected?: (text: string) => void;
  onViewIdCreated?: (viewId: string) => void;
}

export function BrowserView({ 
  viewId, 
  url, 
  isActive = false, 
  onLoad,
  className = "",
  onTextSelected,
  onViewIdCreated
}: BrowserViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentViewId, setCurrentViewId] = useState<string | null>(null);

  useEffect(() => {
    if (!containerRef.current || !isActive) return;

    setIsLoading(true);
    setError(null);

    const loadBrowserView = async () => {
      try {
        let currentViewId = viewId;
        
        // TODO: Browser functionality needs API methods to be added to the unified API service
        // The following functionality is currently commented out until browser methods are added:
        // - api.createBrowserView()
        // - api.setBrowserViewBounds()
        // - api.loadURL()
        
        const envInfo = await api.getEnvironmentInfo();
        if (!envInfo.isElectron) {
          throw new Error('Browser views are only available in Electron environment');
        }
        
        // Currently using direct window.electronAPI calls until unified API methods are implemented
        // Create browser view if no viewId is provided
        if (!currentViewId) {
          currentViewId = await window.electronAPI.createBrowserView({
            url: url || 'https://www.google.com',
            bounds: { x: 0, y: 0, width: 800, height: 600 },
            userProfilePath: process.env.BROWSER_PROFILE_PATH // Pass user profile path for cookies/history
          });
          setCurrentViewId(currentViewId);
          onViewIdCreated?.(currentViewId);
        }
        
        // Set the bounds to match our container
        if (containerRef.current && currentViewId) {
          const rect = containerRef.current.getBoundingClientRect();
          // Calculate bounds relative to the main window, accounting for scroll position
          const bounds = {
            x: Math.round(rect.left + window.scrollX),
            y: Math.round(rect.top + window.scrollY),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          };
          console.log('Setting browser view bounds:', bounds);
          await window.electronAPI.setBrowserViewBounds(currentViewId, bounds);
        }

        // Load URL if provided and we have a viewId
        if (url && currentViewId) {
          await window.electronAPI.loadURL(currentViewId, url);
        }

        setIsLoading(false);
        if (onLoad) onLoad();
      } catch (err) {
        console.error('Failed to load browser view:', err);
        setError(err instanceof Error ? err.message : 'Failed to load browser');
        setIsLoading(false);
      }
    };

    loadBrowserView();

    // Cleanup function - only destroy if we created the view (no viewId was provided)
    return () => {
      if (!viewId) {
        // We created the view, so we should destroy it
        // Note: We can't easily track the created viewId here, so we'll rely on the parent to handle cleanup
      }
    };
  }, [viewId, isActive]); // Removed onLoad from dependencies to prevent infinite loop

  // Set up text selection listener
  useEffect(() => {
    if (!onTextSelected) return;

    const handleTextSelected = (data: { viewId: string; text: string }) => {
      if (data.viewId === (viewId || currentViewId) && onTextSelected) {
        onTextSelected(data.text);
      }
    };

    // TODO: Replace with api.onTextSelected() and api.removeTextSelectionListener() once browser methods are added to unified API
    window.electronAPI.onTextSelected(handleTextSelected);

    return () => {
      window.electronAPI.removeTextSelectionListener();
    };
  }, [viewId, currentViewId]); // Removed onTextSelected from dependencies to prevent infinite loop

  // Separate effect for URL changes with debouncing to prevent loops
  useEffect(() => {
    if (!viewId || !url || !isActive) return;

    const navigateToUrl = async () => {
      try {
        setIsLoading(true);
        console.log('BrowserView navigating to:', url);
        // TODO: Replace with api.loadURL() once browser methods are added to unified API
        await window.electronAPI.loadURL(viewId, url);
        setIsLoading(false);
      } catch (err) {
        console.error('Failed to navigate to URL:', err);
        setError(err instanceof Error ? err.message : 'Failed to navigate');
        setIsLoading(false);
      }
    };

    // Debounce navigation to prevent rapid URL changes
    const timeoutId = setTimeout(navigateToUrl, 300);
    return () => clearTimeout(timeoutId);
  }, [url, viewId, isActive]);

  // Effect to handle scroll and resize events for browser view positioning
  useEffect(() => {
    if (!viewId || !isActive || !containerRef.current) return;

    const updateBounds = async () => {
      try {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
          const bounds = {
            x: Math.round(rect.left + window.scrollX),
            y: Math.round(rect.top + window.scrollY),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          };
          // TODO: Replace with api.setBrowserViewBounds() once browser methods are added to unified API
          await window.electronAPI.setBrowserViewBounds(viewId, bounds);
        }
      } catch (err) {
        console.error('Failed to update browser view bounds:', err);
      }
    };

    // Update bounds on scroll and resize
    window.addEventListener('scroll', updateBounds);
    window.addEventListener('resize', updateBounds);
    
    // Also update when the container changes size
    const resizeObserver = new ResizeObserver(updateBounds);
    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      window.removeEventListener('scroll', updateBounds);
      window.removeEventListener('resize', updateBounds);
      resizeObserver.disconnect();
    };
  }, [viewId, isActive]);

  if (!isActive) {
    return null;
  }

  return (
    <div 
      ref={containerRef}
      className={`browser-view-container ${className}`}
      style={{
        width: '100%',
        height: className.includes('h-full') ? '100%' : '400px',
        border: className.includes('h-full') ? 'none' : '1px solid #374151',
        borderRadius: className.includes('h-full') ? '0' : '8px',
        overflow: 'hidden',
        backgroundColor: className.includes('h-full') ? 'transparent' : '#1f2937',
        position: 'relative'
      }}
    >
      {isLoading && (
        <div className="flex items-center justify-center h-full">
          <div className="text-zinc-400">Loading browser...</div>
        </div>
      )}
      
      {error && (
        <div className="flex items-center justify-center h-full">
          <div className="text-red-400">Error: {error}</div>
        </div>
      )}
      
      {!isLoading && !error && (
        <div className="w-full h-full">
          {/* Browser view will be embedded here by Electron */}
        </div>
      )}
    </div>
  );
}
