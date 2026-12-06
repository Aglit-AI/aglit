// Every environment's app scheme (aglit-ai, aglit-ai-dev, aglit-ai-staging, …).
const SESSION_ASSET_SCHEME_PATTERN = /^aglit-ai(?:-[a-z]+)?:\/\/session\//i;
const SESSION_VIDEO_LINK_PATTERN = /\.(?:m4v|mov|mp4|ogv|webm)(?:[?#]|$)/i;
const SESSION_AUDIO_LINK_PATTERN = /\.(?:aac|flac|m4a|mp3|oga|ogg|wav)(?:[?#]|$)/i;
const SESSION_IMAGE_LINK_PATTERN = /\.(?:avif|gif|jpe?g|png|webp)(?:[?#]|$)/i;

// A link to a session image asset renders as the image itself, so agents'
// "[Screenshot](/session-assets/...png)" links show what they saw.
export const isSessionImageLink = (href: string | undefined): boolean =>
  Boolean(href) &&
  (SESSION_ASSET_SCHEME_PATTERN.test(href!) || href!.includes('/session-assets/')) &&
  SESSION_IMAGE_LINK_PATTERN.test(href!);

export const getSessionMediaIdentity = (href: string): string => {
  const trimmed = href.trim();
  const schemeTail = trimmed.replace(SESSION_ASSET_SCHEME_PATTERN, '');
  if (schemeTail !== trimmed) {
    return `/session-assets/${schemeTail.split(/[?#]/, 1)[0]}`;
  }
  try {
    const parsed = new URL(trimmed, 'https://session-asset.invalid/');
    const markerIndex = parsed.pathname.indexOf('/session-assets/');
    return markerIndex >= 0 ? parsed.pathname.slice(markerIndex) : parsed.pathname;
  } catch {
    return trimmed.split(/[?#]/, 1)[0];
  }
};

export const getSessionMediaLinkKind = (href: string | undefined): 'video' | 'audio' | null => {
  if (
    !href ||
    (!SESSION_ASSET_SCHEME_PATTERN.test(href) &&
      !href.includes('/session-assets/'))
  )
    return null;
  if (SESSION_VIDEO_LINK_PATTERN.test(href)) return 'video';
  if (SESSION_AUDIO_LINK_PATTERN.test(href)) return 'audio';
  return null;
};

export const getSessionMediaIdentitiesFromMarkdown = (content: string): Set<string> => {
  const identities = new Set<string>();
  // Examples inside code are text, not rendered media.
  const renderedContent = content
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm, '')
    .replace(/(`+)[\s\S]*?\1/g, '');
  const markdownTargetPattern = /(!?)\[[^\]\n]*\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of renderedContent.matchAll(markdownTargetPattern)) {
    const href = match[2]?.trim();
    // Images render inline regardless of extension; links render inline when
    // they point at session video, audio or image assets.
    if (href && (match[1] === '!' || getSessionMediaLinkKind(href) || isSessionImageLink(href))) {
      identities.add(getSessionMediaIdentity(href));
    }
  }
  return identities;
};
