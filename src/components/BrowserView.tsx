import React, { useEffect, useRef, useState } from 'react';

interface BrowserViewProps {
  viewId?: string;
  url?: string;
  isActive?: boolean;
  onLoad?: () => void;
  className?: string;
}

export function BrowserView({ 
  viewId, 
  url, 
  isActive = false, 
  onLoad,
  className = "" 
}: BrowserViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!containerRef.current || !isActive) return;

    setIsLoading(true);
    setError(null);

    const loadBrowserView = async () => {
      try {
        let currentViewId = viewId;
        
        // Create browser view if no viewId is provided
        if (!currentViewId) {
          currentViewId = await window.electronAPI.createBrowserView({
            url: url || 'https://www.google.com',
            bounds: { x: 0, y: 0, width: 800, height: 600 }
          });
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
        onLoad?.();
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
  }, [viewId, isActive, onLoad]);

  // Separate effect for URL changes to ensure navigation works
  useEffect(() => {
    if (!viewId || !url || !isActive) return;

    const navigateToUrl = async () => {
      try {
        setIsLoading(true);
        await window.electronAPI.loadURL(viewId, url);
        setIsLoading(false);
      } catch (err) {
        console.error('Failed to navigate to URL:', err);
        setError(err instanceof Error ? err.message : 'Failed to navigate');
        setIsLoading(false);
      }
    };

    navigateToUrl();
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
