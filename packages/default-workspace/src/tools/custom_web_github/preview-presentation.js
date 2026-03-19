function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function toText(value) {
  if (!isNonEmptyString(value)) {
    return null;
  }
  return value.trim();
}

function toStringArray(value) {
  if (Array.isArray(value)) {
    return value
      .map(entry => (isNonEmptyString(entry) ? entry.trim() : null))
      .filter(entry => Boolean(entry));
  }
  const single = toText(value);
  return single ? [single] : [];
}

function getPreviewPresentation(input) {
  const action = isNonEmptyString(input?.action) ? input.action.trim().toLowerCase() : '';
  if (action !== 'create_pr_with_media') {
    return [];
  }

  const objects = [];

  const title = toText(input.title);
  if (title) {
    objects.push({
      name: 'title',
      label: 'PR Title',
      type: 'text',
      value: title,
    });
  }

  const review =
    toText(input.reviewMarkdown) || toText(input.codeReview) || toText(input.reviewSummary);
  if (review) {
    objects.push({
      name: 'reviewMarkdown',
      label: 'Code Review',
      type: 'markdown',
      value: review,
    });
  }

  const body = toText(input.body);
  if (body) {
    objects.push({
      name: 'body',
      label: 'PR Body',
      type: 'text',
      value: body,
    });
  }

  const screenshotPaths = toStringArray(input.screenshotPaths);
  if (screenshotPaths.length > 0) {
    objects.push({
      name: 'screenshotPaths',
      label: screenshotPaths.length > 1 ? 'Screenshots' : 'Screenshot',
      type: 'asset',
      assetKind: 'image',
      value: screenshotPaths,
    });
  }

  const videoPaths = toStringArray(input.videoPaths);
  if (videoPaths.length > 0) {
    objects.push({
      name: 'videoPaths',
      label: videoPaths.length > 1 ? 'Videos' : 'Video',
      type: 'asset',
      assetKind: 'file',
      value: videoPaths,
    });
  }

  const fileAssetPaths = toStringArray(input.fileAssetPaths);
  if (fileAssetPaths.length > 0) {
    objects.push({
      name: 'fileAssetPaths',
      label: fileAssetPaths.length > 1 ? 'Files' : 'File',
      type: 'asset',
      assetKind: 'file',
      value: fileAssetPaths,
    });
  }

  return objects;
}

export { getPreviewPresentation };
