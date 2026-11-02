import { memo } from 'react';

import { Camera, CheckCircle2, Clock, Video, XCircle } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Camera stream data from p1_camera tool */
interface CameraStream {
  streamId?: string;
  label?: string;
  status?: 'pending' | 'running' | 'capturing' | 'stopped' | 'error';
  fps?: number;
  frameCount?: number;
  latestFrameSessionAssetUri?: string;
}

/** Camera tool output format */
interface CameraToolOutput {
  success?: boolean;
  stream?: CameraStream;
  streams?: CameraStream[];
  cameras?: unknown[];
  message?: string;
}

/** Simple response preview for p1_camera tool */
export const CameraResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const output = extractTypedOutput<CameraToolOutput>(undefined, _meta);
  const action = args?.action as string | undefined;
  const success = output?.success !== false && !isError;
  const stream = output?.stream;
  const streams = output?.streams ?? [];

  // Icon based on action/status
  const getIcon = () => {
    if (isError) return <XCircle size={12} />;
    if (stream?.status === 'capturing' || stream?.status === 'running') return <Video size={12} />;
    if (stream?.status === 'pending') return <Clock size={12} />;
    if (action === 'list') return <Camera size={12} />;
    return <CheckCircle2 size={12} />;
  };

  // Message based on action/status
  const getMessage = () => {
    if (isError) return output?.message || 'Camera operation failed';

    // List action
    if (action === 'list') {
      const cameraCount = output?.cameras?.length ?? 0;
      const streamCount = streams.length;
      return `${cameraCount} camera${cameraCount !== 1 ? 's' : ''}, ${streamCount} stream${streamCount !== 1 ? 's' : ''}`;
    }

    // Single stream operations
    if (stream) {
      const label = stream.label || 'Camera';
      switch (stream.status) {
        case 'running':
        case 'capturing':
          return `${label}: live${stream.frameCount ? ` (${stream.frameCount} frames)` : ''}`;
        case 'pending':
          return `${label}: waiting for permission`;
        case 'stopped':
          return `${label}: stopped`;
        default:
          return output?.message || `${label}: ${stream.status || 'ready'}`;
      }
    }

    return output?.message || (success ? 'Camera operation complete' : 'Camera operation failed');
  };

  return (
    <div className="flex items-center gap-1.5 text-neutral-950">
      {getIcon()}
      <span className="text-[11px] font-medium">{getMessage()}</span>
    </div>
  );
});
CameraResponse.displayName = 'CameraResponse';
