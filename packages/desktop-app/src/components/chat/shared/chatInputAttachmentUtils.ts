import type { CapturedScreenshot } from '../AppPickerDialog';

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB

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
      error: `Attachments must be smaller than ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`,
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

export {
  MAX_ATTACHMENT_BYTES,
  formatFileSize,
  buildAttachmentFromFile,
  buildAttachmentFromScreenshot,
};
