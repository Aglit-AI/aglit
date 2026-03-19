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
  if (action === 'send_message') {
    const objects = [];
    const message = firstText(input, ['prompt', 'message', 'messageText', 'content', 'text']);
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
    if (dedupedImages.length > 0) {
      objects.push({
        name: 'attachments',
        label: dedupedImages.length > 1 ? 'Image Attachments' : 'Image Attachment',
        type: 'asset',
        assetKind: 'image',
        value: dedupedImages,
      });
    }
    const dedupedFiles = Array.from(new Set(fileCandidates));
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

  if (action !== 'imagine') {
    return [];
  }

  const objects = [];
  const prompt = firstText(input, ['prompt', 'message', 'content', 'text']);
  if (prompt) {
    objects.push({
      name: 'prompt',
      label: 'Prompt',
      type: 'text',
      value: prompt,
    });
  }
  if (isNonEmptyString(input.imagineType)) {
    objects.push({
      name: 'imagineType',
      label: 'Mode',
      type: 'value',
      value: input.imagineType.trim(),
    });
  }
  if (isNonEmptyString(input.startImageFilePath)) {
    objects.push({
      name: 'startImageFilePath',
      label: 'Start Image',
      type: 'asset',
      assetKind: 'image',
      value: input.startImageFilePath.trim(),
    });
  }
  if (isNonEmptyString(input.imageFilePath)) {
    objects.push({
      name: 'imageFilePath',
      label: 'Start Image',
      type: 'asset',
      assetKind: 'image',
      value: input.imageFilePath.trim(),
    });
  }
  if (isNonEmptyString(input.startImageUrl)) {
    objects.push({
      name: 'startImageUrl',
      label: 'Start Image URL',
      type: 'asset',
      assetKind: 'image',
      value: input.startImageUrl.trim(),
    });
  }
  if (Array.isArray(input.fileAssetPaths)) {
    const assets = input.fileAssetPaths.filter(isNonEmptyString).map(value => value.trim());
    if (assets.length > 0) {
      objects.push({
        name: 'fileAssetPaths',
        label: assets.length > 1 ? 'Input Assets' : 'Input Asset',
        type: 'asset',
        assetKind: 'image',
        value: Array.from(new Set(assets)),
      });
    }
  }
  return objects;
}

export { getPreviewPresentation };
