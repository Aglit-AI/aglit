import { memo } from 'react';

interface ScreenshotPreviewProps {
  screenshotUrl?: string;
  title: string;
  icon: React.ReactNode;
  description?: string;
  reason?: string;
  children?: React.ReactNode;
}

export const ScreenshotPreview = memo(
  ({ screenshotUrl, title, icon, description, reason, children }: ScreenshotPreviewProps) => (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-blue-300">
        {icon}
        <span className="font-medium">{title}</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      {description && <div className="text-sm text-slate-300">{description}</div>}
      {screenshotUrl && (
        <div className="rounded-lg border border-slate-700/60 overflow-hidden bg-slate-950">
          <img
            src={screenshotUrl}
            alt={title}
            className="w-full h-auto max-h-[400px] object-contain"
            onError={e => {
              (e.target as HTMLImageElement).style.display = 'none';
            }}
          />
        </div>
      )}
      {children}
    </div>
  )
);
ScreenshotPreview.displayName = 'ScreenshotPreview';
