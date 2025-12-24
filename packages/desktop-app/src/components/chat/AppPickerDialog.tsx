import { memo, useEffect, useState, useCallback } from 'react';
import { Dialog } from '../Dialog';
import { typedApi } from '../../api/desktop-api';
import { Loader2, Monitor, AppWindow, RefreshCw, Camera, ChevronDown } from 'lucide-react';

interface WindowInfo {
  id: string;
  title: string;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  isFrontmost: boolean;
  windowNumber?: number;
}

interface ApplicationInfo {
  name: string;
  appId: string;
  frontmost: boolean;
  windows: WindowInfo[];
  icon?: string | null; // base64 data URL
}

export interface CapturedScreenshot {
  data: string; // base64
  mimeType: string;
  width: number;
  height: number;
  windowTitle: string;
  appName: string;
  appId: string;
  windowId: string;
  windowName?: string | null;
  appIcon?: string | null;
}

interface AppPickerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onScreenshotCaptured: (screenshot: CapturedScreenshot) => void;
}

export const AppPickerDialog = memo(function AppPickerDialog({
  isOpen,
  onClose,
  onScreenshotCaptured,
}: AppPickerDialogProps) {
  const [applications, setApplications] = useState<ApplicationInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState<string | null>(null);
  const [expandedApp, setExpandedApp] = useState<string | null>(null);

  const fetchApplications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await typedApi.get('/desktop-sessions/running-applications');
      setApplications((response.applications as ApplicationInfo[]) || []);
      // Auto-expand frontmost app
      const frontmost = (response.applications as ApplicationInfo[])?.find(app => app.frontmost);
      if (frontmost) {
        setExpandedApp(frontmost.appId);
      } else if ((response.applications as ApplicationInfo[])?.length > 0) {
        setExpandedApp((response.applications as ApplicationInfo[])[0].appId);
      }
    } catch (err) {
      console.error('Failed to fetch applications:', err);
      setError('Failed to fetch running applications');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      fetchApplications();
    }
  }, [isOpen, fetchApplications]);

  const handleCaptureWindow = async (app: ApplicationInfo, window: WindowInfo) => {
    const captureKey = `${app.appId}:${window.id}`;
    setCapturing(captureKey);
    try {
      const response = await typedApi.post('/desktop-sessions/capture-window', {
        appId: app.appId,
        windowId: window.id,
      });

      if (response.success && (response as { success?: boolean; screenshot?: CapturedScreenshot }).screenshot) {
        onScreenshotCaptured((response as { success?: boolean; screenshot?: CapturedScreenshot }).screenshot!);
        onClose();
      } else {
        setError('Failed to capture screenshot');
      }
    } catch (err) {
      console.error('Failed to capture window:', err);
      setError('Failed to capture window screenshot');
    } finally {
      setCapturing(null);
    }
  };

  const toggleExpand = (appId: string) => {
    setExpandedApp(prev => (prev === appId ? null : appId));
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Capture App Screenshot"
      maxWidth="lg"
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <p className="text-sm text-slate-300/80">
            Select an application window to capture and attach to your message.
          </p>
          <button
            type="button"
            onClick={fetchApplications}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600/60 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700/80 disabled:opacity-50"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        {loading && applications.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-8 w-8 animate-spin text-sky-400" />
          </div>
        ) : applications.length === 0 ? (
          <div className="rounded-lg border border-slate-700/60 bg-slate-800/40 px-4 py-8 text-center text-sm text-slate-400">
            <Monitor className="mx-auto mb-3 h-8 w-8 opacity-50" />
            <p>No visible application windows found.</p>
          </div>
        ) : (
          <div className="max-h-[400px] space-y-2 overflow-y-auto pr-1">
            {applications.map(app => {
              const isExpanded = expandedApp === app.appId;

              return (
                <div
                  key={app.appId}
                  className="rounded-lg border border-slate-700/60 bg-slate-800/40 overflow-hidden"
                >
                  {/* App header - always clickable to expand */}
                  <div
                    className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-slate-700/40 transition-colors"
                    onClick={() => toggleExpand(app.appId)}
                  >
                    {/* App icon */}
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-700/60 overflow-hidden flex-shrink-0">
                      {app.icon ? (
                        <img
                          src={app.icon}
                          alt={app.name}
                          className="h-8 w-8 object-contain"
                        />
                      ) : (
                        <AppWindow size={16} className="text-sky-300" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-100 truncate">
                          {app.name}
                        </span>
                        {app.frontmost && (
                          <span className="rounded-full bg-sky-500/20 px-2 py-0.5 text-[10px] font-medium text-sky-300 uppercase tracking-wider">
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-400 truncate">
                        {app.windows.length} window{app.windows.length !== 1 ? 's' : ''}
                      </p>
                    </div>

                    {/* Expand/collapse indicator */}
                    <ChevronDown
                      size={16}
                      className={`text-slate-400 transition-transform flex-shrink-0 ${isExpanded ? 'rotate-180' : ''}`}
                    />
                  </div>

                  {/* Windows list (expanded) */}
                  {isExpanded && (
                    <div className="border-t border-slate-700/40 bg-slate-900/40 px-4 py-2 space-y-1">
                      {app.windows.map(window => (
                        <div
                          key={window.id}
                          className="flex items-center justify-between gap-3 rounded-lg px-3 py-2 hover:bg-slate-700/30 transition-colors"
                        >
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-slate-200 truncate">
                              {window.title || 'Untitled Window'}
                            </p>
                            <p className="text-xs text-slate-500">
                              {window.bounds
                                ? `${window.bounds.width}x${window.bounds.height}`
                                : 'Unknown size'}
                              {window.isFrontmost && (
                                <span className="ml-2 text-sky-400">Frontmost</span>
                              )}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              handleCaptureWindow(app, window);
                            }}
                            disabled={capturing !== null}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-sky-500 px-3 py-1.5 text-xs font-medium text-white transition-all hover:shadow-[0_0_20px_rgba(59,130,246,0.4)] disabled:opacity-50"
                          >
                            {capturing === `${app.appId}:${window.id}` ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <Camera size={12} />
                            )}
                            Capture
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
});
