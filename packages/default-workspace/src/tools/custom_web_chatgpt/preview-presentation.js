function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function firstText(input, keys) {
  for (const key of keys) {
    const value = input?.[key];
    if (isNonEmptyString(value)) {
      return value.trim();
    }
  }
  return null;
}

function isImageAssetPath(value) {
  return /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?)($|[?#])/i.test(value);
}

function pushAssetPath(value, imageCandidates, fileCandidates) {
  if (!isNonEmptyString(value)) {
    return;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return;
  }
  if (isImageAssetPath(trimmed)) {
    imageCandidates.push(trimmed);
    return;
  }
  fileCandidates.push(trimmed);
}

function getAttachmentCandidate(entry) {
  if (isNonEmptyString(entry)) {
    return entry;
  }
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  return (
    entry.url ||
    entry.path ||
    entry.filePath ||
    entry.file_path ||
    entry.sessionAssetUri ||
    entry.src ||
    null
  );
}

function getPreviewPresentation(input) {
  const action = isNonEmptyString(input?.action) ? input.action.trim().toLowerCase() : '';
  if (action !== 'send_message') {
    return [];
  }

  const objects = [];
  const message = firstText(input, ['message', 'prompt', 'messageText', 'content', 'text']);
  if (message) {
    objects.push({
      name: 'message',
      label: 'Message',
      type: 'text',
      value: message,
    });
  }

  const imageCandidates = [];
  const fileCandidates = [];
  pushAssetPath(input.imageFilePath, imageCandidates, fileCandidates);
  pushAssetPath(input.imagePath, imageCandidates, fileCandidates);
  pushAssetPath(input.image_url, imageCandidates, fileCandidates);
  pushAssetPath(input.imageUrl, imageCandidates, fileCandidates);
  if (Array.isArray(input.referenceImagePaths)) {
    for (const entry of input.referenceImagePaths) {
      pushAssetPath(entry, imageCandidates, fileCandidates);
    }
  }
  if (Array.isArray(input.imageFilePaths)) {
    for (const entry of input.imageFilePaths) {
      pushAssetPath(entry, imageCandidates, fileCandidates);
    }
  }
  if (Array.isArray(input.fileAssetPaths)) {
    for (const entry of input.fileAssetPaths) {
      pushAssetPath(entry, imageCandidates, fileCandidates);
    }
  }
  if (Array.isArray(input.attachments)) {
    for (const entry of input.attachments) {
      pushAssetPath(getAttachmentCandidate(entry), imageCandidates, fileCandidates);
    }
  }

  const dedupedImages = Array.from(new Set(imageCandidates));
  const dedupedFiles = Array.from(new Set(fileCandidates));
  if (dedupedImages.length > 0) {
    objects.push({
      name: 'attachments',
      label: dedupedImages.length > 1 ? 'Image Attachments' : 'Image Attachment',
      type: 'asset',
      assetKind: 'image',
      value: dedupedImages,
    });
  }
  if (dedupedFiles.length > 0) {
    objects.push({
      name: 'fileAttachments',
      label: dedupedFiles.length > 1 ? 'File Attachments' : 'File Attachment',
      type: 'asset',
      assetKind: 'file',
      value: dedupedFiles,
    });
  }
  return objects;
}

export { getPreviewPresentation };
