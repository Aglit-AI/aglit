const NON_IMAGE_DATA_URL_PATTERN = /^data:(?!image\/)/i;
const HTML_DOCUMENT_PATTERN = /(?:^|[?#/&=])(?:text%2[fF]html|text\/html|[^?#&]*\.(?:html?|xhtml)(?:$|[?#&]))/i;

export function isRenderableVisualFrameSrc(src: string | null | undefined): src is string {
  if (typeof src !== 'string') {
    return false;
  }
  const trimmed = src.trim();
  if (!trimmed) {
    return false;
  }
  if (NON_IMAGE_DATA_URL_PATTERN.test(trimmed)) {
    return false;
  }
  if (HTML_DOCUMENT_PATTERN.test(trimmed)) {
    return false;
  }
  return true;
}

export function selectVisualFrameSrc(params: {
  rawFrameSrc: string | null | undefined;
  signedUrl: string | undefined;
  isRemoteUserChat: boolean;
}): string | undefined {
  const signedUrl = isRenderableVisualFrameSrc(params.signedUrl) ? params.signedUrl : undefined;
  const rawFrameSrc = isRenderableVisualFrameSrc(params.rawFrameSrc)
    ? params.rawFrameSrc
    : undefined;
  if (params.isRemoteUserChat) {
    // Keep rendering from the unsigned asset URL while async signing catches up.
    // This avoids transient src drops in remote chat that can look like flicker.
    return signedUrl ?? rawFrameSrc;
  }
  return rawFrameSrc;
}
