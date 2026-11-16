const REMOTE_ACCESS_PAGE_PREFIX = '/remote-access';

export const PRESERVED_ROOT_ASSET_PATHS = new Set([
  '/favicon.png',
  '/logo.png',
  '/logo-icon.png',
  '/aglit-splash-screen.mp4',
  '/startup-triangle-overlay-vertical.svg',
  '/startup-bootstrap.js',
  '/oauth-callback-bridge.js',
]);

export const PRESERVED_ROOT_ASSET_PATH_PREFIXES = ['/models/'] as const;

const PRESERVED_VITE_DEV_PATH_PREFIXES = [
  '/@vite',
  '/@react-refresh',
  '/@fs/',
  '/src/',
  '/node_modules/.vite/',
] as const;

const withoutTrailingSlash = (value: string): string => {
  let result = value;
  while (result.length > 1 && result.endsWith('/')) {
    result = result.slice(0, -1);
  }
  return result;
};

export const normalizeScopedPrefix = (value: string): string => {
  let result = value;
  const duplicatedPrefix = `${REMOTE_ACCESS_PAGE_PREFIX}/`;
  while (result.includes(`${duplicatedPrefix}/`)) {
    result = result.replaceAll(`${duplicatedPrefix}/`, duplicatedPrefix);
  }
  return result;
};

export const canonicalizeRemoteAccessPath = (pathname: string): string => {
  const normalizedPath = normalizeScopedPrefix(pathname || '/');
  if (
    normalizedPath === '/remote-access/' ||
    normalizedPath === '/remote-access/workspaces' ||
    normalizedPath === '/remote-access/workspaces/'
  ) {
    return REMOTE_ACCESS_PAGE_PREFIX;
  }
  if (normalizedPath.startsWith('/devices/') || normalizedPath.startsWith('/employees/')) {
    return withoutTrailingSlash(normalizedPath);
  }
  return normalizedPath;
};

const canonicalAssetPath = (rawPath: string, basePrefix: string): string => {
  const normalizedScope = withoutTrailingSlash(basePrefix);
  let normalizedPath = rawPath;
  if (normalizedPath.startsWith('./')) {
    normalizedPath = normalizedPath.slice(1);
  } else if (!normalizedPath.startsWith('/')) {
    normalizedPath = `/${normalizedPath}`;
  }
  if (
    normalizedPath === normalizedScope ||
    normalizedPath.startsWith(`${normalizedScope}/`) ||
    normalizedPath.startsWith(`${REMOTE_ACCESS_PAGE_PREFIX}/`)
  ) {
    return normalizeScopedPrefix(normalizedPath);
  }
  return normalizeScopedPrefix(`${normalizedScope}${normalizedPath}`);
};

const splitPathSuffix = (value: string): { path: string; suffix: string } => {
  const queryIndex = value.indexOf('?');
  const hashIndex = value.indexOf('#');
  const suffixIndex =
    queryIndex < 0 ? hashIndex : hashIndex < 0 ? queryIndex : Math.min(queryIndex, hashIndex);
  return suffixIndex < 0
    ? { path: value, suffix: '' }
    : { path: value.slice(0, suffixIndex), suffix: value.slice(suffixIndex) };
};

const rewriteAssetReference = (value: string, basePrefix: string): string => {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
    return value;
  }
  try {
    const parsed = new URL(trimmed, 'https://remote-shell.invalid');
    if (parsed.origin !== 'https://remote-shell.invalid') {
      return value;
    }
  } catch {
    return value;
  }
  const { path, suffix } = splitPathSuffix(trimmed);
  if (
    PRESERVED_ROOT_ASSET_PATHS.has(path) ||
    PRESERVED_ROOT_ASSET_PATH_PREFIXES.some(prefix => path.startsWith(prefix)) ||
    PRESERVED_VITE_DEV_PATH_PREFIXES.some(prefix => path.startsWith(prefix))
  ) {
    return value;
  }
  return `${canonicalAssetPath(path, basePrefix)}${suffix}`;
};

export type RemoteHtmlTransformOptions = {
  basePrefix?: string;
  headHtml?: string;
  title?: string | null;
  faviconHref?: string | null;
  nonce?: string;
};

/**
 * All mutation of a fetched application shell goes through the runtime HTML parser.
 * This deliberately avoids regular-expression parsing of HTML or JavaScript.
 */
export const transformRemoteHtml = async (
  html: string,
  options: RemoteHtmlTransformOptions
): Promise<string> => {
  const rewriter = new HTMLRewriter();
  const basePrefix = options.basePrefix;
  const nonce = options.nonce;
  const title = options.title;
  const faviconHref = options.faviconHref?.trim() || null;

  if (basePrefix) {
    for (const attribute of ['src', 'href'] as const) {
      rewriter.on(`[${attribute}]`, {
        element(element) {
          const currentValue = element.getAttribute(attribute);
          if (currentValue !== null) {
            element.setAttribute(attribute, rewriteAssetReference(currentValue, basePrefix));
          }
        },
      });
    }
  }

  if (nonce) {
    rewriter.on('script', {
      element(element) {
        element.setAttribute('nonce', nonce);
      },
    });
  }

  if (title) {
    rewriter.on('title', {
      element(element) {
        element.setInnerContent(title);
      },
    });
  }

  if (faviconHref) {
    rewriter.on('link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]', {
      element(element) {
        element.remove();
      },
    });
  }

  rewriter.on('head', {
    element(element) {
      const iconHtml = faviconHref
        ? `<link rel="icon" type="image/png" href="${faviconHref}"><link rel="shortcut icon" type="image/png" href="${faviconHref}"><link rel="apple-touch-icon" href="${faviconHref}">`
        : '';
      const content = `${iconHtml}${options.headHtml ?? ''}`;
      if (content) {
        element.prepend(content, { html: true });
      }
    },
  });

  const response = rewriter.transform(
    new Response(html, { headers: { 'content-type': 'text/html; charset=UTF-8' } })
  );
  return response.text();
};
