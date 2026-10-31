import type { CapturedScreenshot } from '../AppPickerDialog';
import type { CapturedAudioClip } from '../AudioCaptureDialog';
import type { CapturedCameraPhoto } from '../CameraCaptureDialog';
import type { CapturedVideoClip } from '../VideoCaptureDialog';
import {
  SKETCH_APP_ICON,
  SKETCH_APP_ID,
  SKETCH_APP_NAME,
  SKETCH_WINDOW_NAME,
} from '../sketch/sketchConstants';

// Keep client-side validation aligned with the API attachment limit.
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB

const formatFileSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const formatted =
    value >= 10 || unitIndex === 0 ? Math.round(value).toString() : value.toFixed(1);
  return `${formatted} ${units[unitIndex]}`;
};

const buildAttachmentFromFile = (file: File) => {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      error: `File is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`,
    } as const;
  }
  const previewUrl = URL.createObjectURL(file);
  const trimmedName =
    typeof file.name === 'string' && file.name.trim().length > 0 ? file.name.trim() : null;
  return {
    attachment: {
      file,
      previewUrl,
      name: trimmedName ?? 'attachment',
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
    },
  } as const;
};

const buildAttachmentFromScreenshot = (screenshot: CapturedScreenshot) => {
  const byteCharacters = atob(screenshot.data);
  const byteNumbers = new Array(byteCharacters.length);
  for (let i = 0; i < byteCharacters.length; i++) {
    byteNumbers[i] = byteCharacters.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNumbers);
  const blob = new Blob([byteArray], { type: screenshot.mimeType });

  const timestamp = Date.now();
  const baseAppName =
    typeof screenshot.appName === 'string' && screenshot.appName.trim()
      ? screenshot.appName.trim()
      : 'App';
  const sanitizedAppName = baseAppName.replace(/[^a-zA-Z0-9]/g, '-');
  const filename = `${sanitizedAppName}-screenshot-${timestamp}.png`;
  const file = new File([blob], filename, { type: screenshot.mimeType });

  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      error: `Screenshot is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`,
    } as const;
  }

  const previewUrl = URL.createObjectURL(file);
  const normalizedAppId =
    typeof screenshot.appId === 'string' && screenshot.appId.trim().length > 0
      ? screenshot.appId.trim()
      : undefined;
  const normalizedAppName =
    typeof screenshot.appName === 'string' && screenshot.appName.trim().length > 0
      ? screenshot.appName.trim()
      : undefined;
  const normalizedWindowId =
    typeof screenshot.windowId === 'string' && screenshot.windowId.trim().length > 0
      ? screenshot.windowId.trim()
      : undefined;
  const normalizedWindowName = (() => {
    if (typeof screenshot.windowName === 'string' && screenshot.windowName.trim().length > 0) {
      return screenshot.windowName.trim();
    }
    if (typeof screenshot.windowTitle === 'string' && screenshot.windowTitle.trim().length > 0) {
      return screenshot.windowTitle.trim();
    }
    return undefined;
  })();
  const normalizedAppIcon =
    typeof screenshot.appIcon === 'string' && screenshot.appIcon.trim().length > 0
      ? screenshot.appIcon
      : undefined;

  const attachment = {
    file,
    previewUrl,
    name: filename,
    mimeType: screenshot.mimeType,
    size: file.size,
    ...(normalizedAppId ? { appId: normalizedAppId } : {}),
    ...(normalizedAppName ? { appName: normalizedAppName } : {}),
    ...(normalizedWindowId ? { windowId: normalizedWindowId } : {}),
    ...(normalizedWindowName ? { windowName: normalizedWindowName } : {}),
    ...(normalizedAppIcon ? { appIcon: normalizedAppIcon } : {}),
  };

  return { attachment } as const;
};

const buildAttachmentFromCameraCapture = (photo: CapturedCameraPhoto) => {
  const byteCharacters = atob(photo.data);
  const byteNumbers = new Array(byteCharacters.length);
  for (let i = 0; i < byteCharacters.length; i++) {
    byteNumbers[i] = byteCharacters.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNumbers);
  const blob = new Blob([byteArray], { type: photo.mimeType });

  const timestamp = Date.now();
  const filename = `camera-capture-${timestamp}.png`;
  const file = new File([blob], filename, { type: photo.mimeType });

  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      error: `Camera capture is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`,
    } as const;
  }

  const previewUrl = URL.createObjectURL(file);
  const normalizedDeviceLabel =
    typeof photo.deviceLabel === 'string' && photo.deviceLabel.trim().length > 0
      ? photo.deviceLabel.trim()
      : undefined;
  const normalizedDeviceId =
    typeof photo.deviceId === 'string' && photo.deviceId.trim().length > 0
      ? photo.deviceId.trim()
      : undefined;

  const attachment = {
    file,
    previewUrl,
    name: filename,
    mimeType: photo.mimeType,
    size: file.size,
    appId: 'camera',
    appName: 'Camera',
    ...(normalizedDeviceId ? { windowId: normalizedDeviceId } : {}),
    ...(normalizedDeviceLabel ? { windowName: normalizedDeviceLabel } : {}),
  };

  return { attachment } as const;
};

const buildAttachmentFromAudioCapture = (clip: CapturedAudioClip) => {
  const file = clip.file;

  if (!(file instanceof File)) {
    return { error: 'Audio capture failed: invalid file.' } as const;
  }

  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      error: `Audio clip is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`,
    } as const;
  }

  const previewUrl = URL.createObjectURL(file);
  const trimmedName =
    typeof file.name === 'string' && file.name.trim().length > 0 ? file.name.trim() : null;
  const name = trimmedName ?? 'audio-capture';

  const normalizedDeviceLabel =
    typeof clip.deviceLabel === 'string' && clip.deviceLabel.trim().length > 0
      ? clip.deviceLabel.trim()
      : undefined;
  const normalizedDeviceId =
    typeof clip.deviceId === 'string' && clip.deviceId.trim().length > 0
      ? clip.deviceId.trim()
      : undefined;

  const attachment = {
    file,
    previewUrl,
    name,
    mimeType: file.type || 'audio/webm',
    size: file.size,
    appId: 'microphone',
    appName: 'Microphone',
    ...(normalizedDeviceId ? { windowId: normalizedDeviceId } : {}),
    ...(normalizedDeviceLabel ? { windowName: normalizedDeviceLabel } : {}),
  };

  return { attachment } as const;
};

const buildAttachmentFromVideoCapture = (clip: CapturedVideoClip) => {
  const file = clip.file;

  if (!(file instanceof File)) {
    return { error: 'Video capture failed: invalid file.' } as const;
  }

  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      error: `Video clip is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`,
    } as const;
  }

  const previewUrl = URL.createObjectURL(file);
  const trimmedName =
    typeof file.name === 'string' && file.name.trim().length > 0 ? file.name.trim() : null;
  const name = trimmedName ?? 'video-capture';

  const normalizedDeviceLabel =
    typeof clip.deviceLabel === 'string' && clip.deviceLabel.trim().length > 0
      ? clip.deviceLabel.trim()
      : undefined;
  const normalizedDeviceId =
    typeof clip.deviceId === 'string' && clip.deviceId.trim().length > 0
      ? clip.deviceId.trim()
      : undefined;

  const attachment = {
    file,
    previewUrl,
    name,
    mimeType: file.type || 'video/webm',
    size: file.size,
    appId: 'camera-video',
    appName: 'Video',
    ...(normalizedDeviceId ? { windowId: normalizedDeviceId } : {}),
    ...(normalizedDeviceLabel ? { windowName: normalizedDeviceLabel } : {}),
  };

  return { attachment } as const;
};

const buildAttachmentFromSketch = (
  file: File,
  options?: {
    streamId?: string;
    windowName?: string;
  }
) => {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      error: `Sketch file is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`,
    } as const;
  }

  const previewUrl = URL.createObjectURL(file);
  const attachment = {
    file,
    previewUrl,
    name:
      typeof file.name === 'string' && file.name.trim().length > 0 ? file.name.trim() : 'sketch',
    mimeType: file.type || 'application/vnd.excalidraw+json',
    size: file.size,
    appId: SKETCH_APP_ID,
    appName: SKETCH_APP_NAME,
    windowId:
      typeof options?.streamId === 'string' && options.streamId.trim().length > 0
        ? options.streamId.trim()
        : 'sketch',
    windowName:
      typeof options?.windowName === 'string' && options.windowName.trim().length > 0
        ? options.windowName.trim()
        : SKETCH_WINDOW_NAME,
    appIcon: SKETCH_APP_ICON,
  };

  return { attachment } as const;
};

const isImageAttachment = (attachment: {
  mimeType?: string | null;
  previewUrl?: string | null;
}): boolean => {
  const mimeType =
    typeof attachment.mimeType === 'string' ? attachment.mimeType.trim().toLowerCase() : '';
  return mimeType.startsWith('image/') && Boolean(attachment.previewUrl);
};

const resolveAttachmentPreview = (attachment: {
  appIcon?: string | null;
  mimeType?: string | null;
  previewUrl?: string | null;
}): { src: string | null; isImagePreview: boolean } => {
  if (isImageAttachment(attachment)) {
    return { src: attachment.previewUrl ?? null, isImagePreview: true };
  }
  return {
    src:
      typeof attachment.appIcon === 'string' && attachment.appIcon.trim().length > 0
        ? attachment.appIcon
        : null,
    isImagePreview: false,
  };
};

const getFilesFromFileList = (fileList: FileList | null | undefined): File[] =>
  Array.from(fileList ?? []).filter((file): file is File => file instanceof File);

const dataTransferHasFiles = (dataTransfer: DataTransfer | null | undefined): boolean => {
  if (!dataTransfer) {
    return false;
  }
  return Array.from(dataTransfer.types ?? []).includes('Files') || dataTransfer.files.length > 0;
};

export {
  MAX_ATTACHMENT_BYTES,
  formatFileSize,
  buildAttachmentFromFile,
  buildAttachmentFromScreenshot,
  buildAttachmentFromCameraCapture,
  buildAttachmentFromAudioCapture,
  buildAttachmentFromVideoCapture,
  buildAttachmentFromSketch,
  resolveAttachmentPreview,
  getFilesFromFileList,
  dataTransferHasFiles,
};
