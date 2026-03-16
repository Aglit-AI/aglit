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

function getPreviewPresentation(input) {
  const action = isNonEmptyString(input?.action) ? input.action.trim().toLowerCase() : '';
  if (action !== 'send_message') {
    return [];
  }

  const objects = [];
  const prompt = firstText(input, ['prompt', 'message', 'text', 'content']);
  if (prompt) {
    objects.push({
      name: 'prompt',
      label: 'Style Prompt',
      type: 'text',
      value: prompt,
    });
  }
  if (isNonEmptyString(input.lyrics)) {
    objects.push({
      name: 'lyrics',
      label: 'Lyrics',
      type: 'text',
      value: input.lyrics.trim(),
    });
  }
  if (isNonEmptyString(input.style)) {
    objects.push({
      name: 'style',
      label: 'Style',
      type: 'value',
      value: input.style.trim(),
    });
  }
  if (isNonEmptyString(input.title)) {
    objects.push({
      name: 'title',
      label: 'Title',
      type: 'value',
      value: input.title.trim(),
    });
  }
  if (typeof input.instrumental === 'boolean') {
    objects.push({
      name: 'instrumental',
      label: 'Instrumental',
      type: 'value',
      value: input.instrumental,
    });
  }
  if (isNonEmptyString(input.audioPath)) {
    objects.push({
      name: 'audioPath',
      label: 'Audio Input',
      type: 'asset',
      assetKind: 'audio',
      value: input.audioPath.trim(),
    });
  }
  if (isNonEmptyString(input.filePath)) {
    objects.push({
      name: 'filePath',
      label: 'Audio Input',
      type: 'asset',
      assetKind: 'audio',
      value: input.filePath.trim(),
    });
  }

  return objects;
}

export { getPreviewPresentation };
