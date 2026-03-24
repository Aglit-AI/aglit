import type { CSSProperties } from 'react';

import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';
import { getScopedPackageResourceUrl } from '@/config/api';

import { useEffect, useMemo, useState } from 'react';

const DEFAULT_FONT_STACK = '"Sora", "Manrope", "Inter Tight", "Segoe UI", sans-serif';
const FONT_FACE_PREFIX = 'AglitWorkspaceFont';
const extractedPaletteCache = new Map<string, WorkspacePalette | null>();

const normalizeAssetPath = (value: string): string =>
  value
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/');

const normalizeReferenceAssetRelativePath = (value: string | undefined): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value
    .trim()
    .replace(/^\/+/, '')
    .replace(/^assets\//i, '')
    .trim();
  return normalized.length > 0 ? normalized : undefined;
};

const resolveWorkspaceBrandingAssetUrl = (
  workspace: Pick<AglitWorkspace, 'kind' | 'workspaceId'>,
  relativePath: string | undefined
): string | undefined => {
  if (workspace.kind !== 'reference') {
    return undefined;
  }
  const workspaceId = workspace.workspaceId?.trim();
  const normalizedPath = normalizeReferenceAssetRelativePath(relativePath);
  if (!workspaceId || !normalizedPath) {
    return undefined;
  }

  return getScopedPackageResourceUrl(
    `/system/package-resources/references/${encodeURIComponent(workspaceId)}/assets/${normalizeAssetPath(normalizedPath)}`,
    workspaceId
  );
};

const resolveWorkspaceCompanyLogoUrl = (
  workspace: Pick<AglitWorkspace, 'kind' | 'workspaceId' | 'companyLogoUrl'>
): string | undefined => {
  if (workspace.kind !== 'reference') {
    return undefined;
  }
  const workspaceId = workspace.workspaceId?.trim();
  const logoValue = workspace.companyLogoUrl?.trim();
  if (!workspaceId || !logoValue) {
    return undefined;
  }

  // Always derive from the same-origin icon proxy endpoint to avoid CORS-tainted canvases.
  return getScopedPackageResourceUrl(
    `/system/package-resources/references/${encodeURIComponent(workspaceId)}/icon`,
    workspaceId
  );
};

type ResolvedWorkspaceFont = {
  family: string;
  sourceUrl: string;
  weight?: string;
  style?: string;
};

type WorkspacePalette = {
  primaryRgb: string;
  secondaryRgb: string;
  appBg: string;
  bgStart: string;
  bgEnd: string;
  sidebarStart: string;
  sidebarEnd: string;
  textGradientStart: string;
  textGradientEnd: string;
};

type Rgb = {
  r: number;
  g: number;
  b: number;
};

type Hsl = {
  h: number;
  s: number;
  l: number;
};

const clampUnit = (value: number): number => Math.max(0, Math.min(1, value));
const clampByte = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));

const rgbToCss = (value: Rgb): string =>
  `${clampByte(value.r)} ${clampByte(value.g)} ${clampByte(value.b)}`;
const rgbToHex = (value: Rgb): string =>
  `#${[value.r, value.g, value.b]
    .map(channel => clampByte(channel).toString(16).padStart(2, '0'))
    .join('')}`;
const rgbToRgba = (value: Rgb, alpha: number): string =>
  `rgba(${clampByte(value.r)}, ${clampByte(value.g)}, ${clampByte(value.b)}, ${alpha.toFixed(2)})`;

const mixRgb = (left: Rgb, right: Rgb, weight: number): Rgb => {
  const t = clampUnit(weight);
  return {
    r: left.r + (right.r - left.r) * t,
    g: left.g + (right.g - left.g) * t,
    b: left.b + (right.b - left.b) * t,
  };
};

const rgbToHsl = (value: Rgb): Hsl => {
  const r = clampUnit(value.r / 255);
  const g = clampUnit(value.g / 255);
  const b = clampUnit(value.b / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let h = 0;
  if (delta > 0) {
    if (max === r) {
      h = ((g - b) / delta + (g < b ? 6 : 0)) / 6;
    } else if (max === g) {
      h = ((b - r) / delta + 2) / 6;
    } else {
      h = ((r - g) / delta + 4) / 6;
    }
  }

  const l = (max + min) / 2;
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
  return { h, s, l };
};

const hslToRgb = (value: Hsl): Rgb => {
  const h = ((value.h % 1) + 1) % 1;
  const s = clampUnit(value.s);
  const l = clampUnit(value.l);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hueToRgb = (t: number): number => {
    let local = t;
    if (local < 0) {
      local += 1;
    }
    if (local > 1) {
      local -= 1;
    }
    if (local < 1 / 6) {
      return p + (q - p) * 6 * local;
    }
    if (local < 1 / 2) {
      return q;
    }
    if (local < 2 / 3) {
      return p + (q - p) * (2 / 3 - local) * 6;
    }
    return p;
  };

  return {
    r: hueToRgb(h + 1 / 3) * 255,
    g: hueToRgb(h) * 255,
    b: hueToRgb(h - 1 / 3) * 255,
  };
};

const tuneColor = (
  value: Rgb,
  options: {
    saturationMul?: number;
    lightnessMul?: number;
    lightnessAdd?: number;
  }
): Rgb => {
  const hsl = rgbToHsl(value);
  return hslToRgb({
    h: hsl.h,
    s: clampUnit(hsl.s * (options.saturationMul ?? 1)),
    l: clampUnit(hsl.l * (options.lightnessMul ?? 1) + (options.lightnessAdd ?? 0)),
  });
};

const deriveWorkspacePaletteFromLogoColors = (
  primaryColor: Rgb,
  secondaryColor: Rgb
): WorkspacePalette => {
  const primary = tuneColor(primaryColor, {
    saturationMul: 0.94,
    lightnessMul: 0.72,
    lightnessAdd: -0.04,
  });
  const secondary = tuneColor(secondaryColor, {
    saturationMul: 0.92,
    lightnessMul: 0.7,
    lightnessAdd: -0.05,
  });
  const deepBase = mixRgb(primary, { r: 4, g: 9, b: 18 }, 0.82);
  const bgStart = tuneColor(mixRgb(primary, deepBase, 0.68), {
    saturationMul: 0.92,
    lightnessMul: 0.48,
    lightnessAdd: -0.06,
  });
  const bgEnd = tuneColor(mixRgb(secondary, deepBase, 0.7), {
    saturationMul: 0.9,
    lightnessMul: 0.42,
    lightnessAdd: -0.08,
  });
  const appBg = tuneColor(mixRgb(bgStart, { r: 2, g: 6, b: 14 }, 0.7), {
    lightnessMul: 0.62,
    lightnessAdd: -0.04,
  });
  const textStart = tuneColor(primary, {
    saturationMul: 0.84,
    lightnessMul: 1.08,
    lightnessAdd: 0.1,
  });
  const textEnd = tuneColor(secondary, {
    saturationMul: 0.82,
    lightnessMul: 1.1,
    lightnessAdd: 0.12,
  });
  const sidebarStart = mixRgb(primary, deepBase, 0.46);
  const sidebarEnd = mixRgb(secondary, deepBase, 0.62);

  return {
    primaryRgb: rgbToCss(primary),
    secondaryRgb: rgbToCss(secondary),
    appBg: rgbToHex(appBg),
    bgStart: rgbToHex(bgStart),
    bgEnd: rgbToHex(bgEnd),
    sidebarStart: rgbToRgba(sidebarStart, 0.88),
    sidebarEnd: rgbToRgba(sidebarEnd, 0.52),
    textGradientStart: rgbToHex(textStart),
    textGradientEnd: rgbToHex(textEnd),
  };
};

const extractWorkspacePaletteFromLogo = async (
  logoUrl: string
): Promise<WorkspacePalette | null> => {
  if (typeof document === 'undefined') {
    return null;
  }
  const image = new Image();
  image.crossOrigin = 'anonymous';

  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('logo-load-failed'));
    image.src = logoUrl;
  });

  const width = Math.max(8, Math.min(48, image.naturalWidth || image.width || 48));
  const height = Math.max(8, Math.min(48, image.naturalHeight || image.height || 48));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    return null;
  }

  context.clearRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;

  let totalWeight = 0;
  let weightedR = 0;
  let weightedG = 0;
  let weightedB = 0;
  let primarySample: { color: Rgb; score: number; h: number } | null = null;
  const samples: Array<{ color: Rgb; score: number; h: number }> = [];

  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3] / 255;
    if (alpha < 0.2) {
      continue;
    }
    const color = {
      r: pixels[index],
      g: pixels[index + 1],
      b: pixels[index + 2],
    };
    const hsl = rgbToHsl(color);
    const chroma = Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b);
    if (chroma < 8 && hsl.l < 0.08) {
      continue;
    }
    const sampleWeight = alpha * (0.35 + hsl.s * 0.9);
    totalWeight += sampleWeight;
    weightedR += color.r * sampleWeight;
    weightedG += color.g * sampleWeight;
    weightedB += color.b * sampleWeight;

    const score = alpha * (hsl.s * 1.25 + (1 - Math.abs(hsl.l - 0.5)) * 0.45);
    const sample = { color, score, h: hsl.h };
    samples.push(sample);
    if (!primarySample || sample.score > primarySample.score) {
      primarySample = sample;
    }
  }

  if (totalWeight <= 0) {
    return null;
  }

  const averageColor: Rgb = {
    r: weightedR / totalWeight,
    g: weightedG / totalWeight,
    b: weightedB / totalWeight,
  };
  const primaryColor = primarySample?.color || averageColor;
  const primaryHue = primarySample?.h ?? rgbToHsl(primaryColor).h;

  let secondarySample: { color: Rgb; score: number; h: number } | null = null;
  for (const sample of samples) {
    const hueDistance = Math.abs(sample.h - primaryHue);
    const circularDistance = Math.min(hueDistance, 1 - hueDistance);
    const distanceWeight = 0.55 + circularDistance;
    const score = sample.score * distanceWeight;
    if (secondarySample === null || score > secondarySample.score) {
      secondarySample = { ...sample, score };
    }
  }

  const secondaryColor = secondarySample
    ? mixRgb(secondarySample.color, averageColor, 0.25)
    : tuneColor(primaryColor, { saturationMul: 0.88, lightnessMul: 1.08, lightnessAdd: 0.06 });

  return deriveWorkspacePaletteFromLogoColors(primaryColor, secondaryColor);
};

const WORKSPACE_PALETTES: Record<string, WorkspacePalette> = {
  'coinbase.com': {
    primaryRgb: '64 129 255',
    secondaryRgb: '70 180 255',
    appBg: '#050b1d',
    bgStart: '#0a1534',
    bgEnd: '#10254f',
    sidebarStart: 'rgba(32, 76, 169, 0.82)',
    sidebarEnd: 'rgba(28, 123, 198, 0.34)',
    textGradientStart: '#89b6ff',
    textGradientEnd: '#c5ecff',
  },
  'capitalone.com': {
    primaryRgb: '118 154 78',
    secondaryRgb: '229 126 98',
    appBg: '#0f1a11',
    bgStart: '#163121',
    bgEnd: '#35512f',
    sidebarStart: 'rgba(44, 94, 63, 0.86)',
    sidebarEnd: 'rgba(211, 129, 99, 0.34)',
    textGradientStart: '#c4f0b1',
    textGradientEnd: '#ffe0cb',
  },
  'scale.com': {
    primaryRgb: '103 176 65',
    secondaryRgb: '237 190 64',
    appBg: '#0f1b10',
    bgStart: '#163219',
    bgEnd: '#2f4f25',
    sidebarStart: 'rgba(39, 92, 45, 0.84)',
    sidebarEnd: 'rgba(185, 138, 39, 0.34)',
    textGradientStart: '#b8f29e',
    textGradientEnd: '#ffe5a8',
  },
  'meridian.ai': {
    primaryRgb: '37 153 131',
    secondaryRgb: '28 111 96',
    appBg: '#061815',
    bgStart: '#0a2b24',
    bgEnd: '#104236',
    sidebarStart: 'rgba(20, 91, 79, 0.78)',
    sidebarEnd: 'rgba(43, 165, 142, 0.3)',
    textGradientStart: '#73e0cb',
    textGradientEnd: '#cbfff4',
  },
  'joinhandshake.com': {
    primaryRgb: '0 164 126',
    secondaryRgb: '0 110 89',
    appBg: '#061712',
    bgStart: '#0b2b22',
    bgEnd: '#14533f',
    sidebarStart: 'rgba(0, 102, 82, 0.78)',
    sidebarEnd: 'rgba(0, 164, 126, 0.28)',
    textGradientStart: '#68e3c3',
    textGradientEnd: '#c9fff0',
  },
  'google.com': {
    primaryRgb: '66 133 244',
    secondaryRgb: '234 67 53',
    appBg: '#0d121d',
    bgStart: '#142238',
    bgEnd: '#3a1a23',
    sidebarStart: 'rgba(45, 84, 157, 0.82)',
    sidebarEnd: 'rgba(154, 54, 44, 0.44)',
    textGradientStart: '#8bbcff',
    textGradientEnd: '#ffb0a8',
  },
  'yelp.com': {
    primaryRgb: '211 35 35',
    secondaryRgb: '140 20 20',
    appBg: '#170909',
    bgStart: '#2a0f0f',
    bgEnd: '#4a1212',
    sidebarStart: 'rgba(140, 20, 20, 0.86)',
    sidebarEnd: 'rgba(211, 35, 35, 0.38)',
    textGradientStart: '#ff9b9b',
    textGradientEnd: '#ffd1d1',
  },
};

const resolveWorkspacePaletteKey = (
  workspace: Pick<AglitWorkspace, 'companyId' | 'slug' | 'companyName'>
): string | null => {
  const candidates = [workspace.companyId, workspace.slug, workspace.companyName]
    .map(value => (typeof value === 'string' ? value.trim().toLowerCase() : ''))
    .filter(Boolean);

  for (const candidate of candidates) {
    if (WORKSPACE_PALETTES[candidate]) {
      return candidate;
    }
    if (candidate.includes('capital') && candidate.includes('one')) {
      return 'capitalone.com';
    }
    if (candidate.includes('coinbase')) {
      return 'coinbase.com';
    }
    if (candidate.includes('scale')) {
      return 'scale.com';
    }
    if (candidate.includes('meridian')) {
      return 'meridian.ai';
    }
    if (candidate.includes('handshake')) {
      return 'joinhandshake.com';
    }
    if (candidate.includes('google')) {
      return 'google.com';
    }
    if (candidate.includes('yelp')) {
      return 'yelp.com';
    }
  }

  return null;
};

type WorkspaceBrandingOutput = {
  backgroundLayer?: string;
  fontFamily?: string;
};

const resolveFallbackWorkspacePalette = (
  workspace: Pick<AglitWorkspace, 'companyId' | 'slug' | 'companyName'>
): WorkspacePalette | null => {
  const paletteKey = resolveWorkspacePaletteKey(workspace);
  return paletteKey ? WORKSPACE_PALETTES[paletteKey] : null;
};

const buildWorkspaceThemeStyle = (palette: WorkspacePalette): CSSProperties =>
  ({
    '--aglit-theme-primary-rgb': palette.primaryRgb,
    '--aglit-theme-secondary-rgb': palette.secondaryRgb,
    '--aglit-theme-app-bg': palette.appBg,
    '--aglit-theme-bg-start': palette.bgStart,
    '--aglit-theme-bg-end': palette.bgEnd,
    '--aglit-theme-sidebar-start': palette.sidebarStart,
    '--aglit-theme-sidebar-end': palette.sidebarEnd,
    '--aglit-theme-text-gradient-start': palette.textGradientStart,
    '--aglit-theme-text-gradient-end': palette.textGradientEnd,
  }) as CSSProperties;

export const useWorkspaceThemeStyle = (
  workspace: Pick<
    AglitWorkspace,
    'kind' | 'workspaceId' | 'companyId' | 'companyName' | 'companyLogoUrl' | 'slug'
  >
): CSSProperties | undefined => {
  const logoPaletteUrl = useMemo(() => resolveWorkspaceCompanyLogoUrl(workspace), [workspace]);
  const fallbackPalette = useMemo(
    () => (workspace.kind === 'reference' ? resolveFallbackWorkspacePalette(workspace) : null),
    [workspace]
  );
  const [palette, setPalette] = useState<WorkspacePalette | null>(() => fallbackPalette);

  useEffect(() => {
    let cancelled = false;

    if (workspace.kind !== 'reference') {
      setPalette(null);
      return;
    }

    if (!logoPaletteUrl) {
      setPalette(fallbackPalette);
      return;
    }

    const cachedPalette = extractedPaletteCache.get(logoPaletteUrl);
    if (cachedPalette !== undefined) {
      setPalette(cachedPalette ?? fallbackPalette);
      return;
    }

    setPalette(current => current ?? fallbackPalette);

    const applyExtractedLogoPalette = async () => {
      try {
        const extracted = await extractWorkspacePaletteFromLogo(logoPaletteUrl);
        extractedPaletteCache.set(logoPaletteUrl, extracted);
        if (!cancelled) {
          setPalette(extracted ?? fallbackPalette);
        }
      } catch {
        extractedPaletteCache.set(logoPaletteUrl, null);
        if (!cancelled) {
          setPalette(fallbackPalette);
        }
      }
    };

    void applyExtractedLogoPalette();

    return () => {
      cancelled = true;
    };
  }, [fallbackPalette, logoPaletteUrl, workspace]);

  return useMemo(() => (palette ? buildWorkspaceThemeStyle(palette) : undefined), [palette]);
};

export const useWorkspaceBranding = (
  workspace: Pick<
    AglitWorkspace,
    | 'kind'
    | 'workspaceId'
    | 'websiteBranding'
    | 'companyId'
    | 'companyName'
    | 'companyLogoUrl'
    | 'slug'
  >
): WorkspaceBrandingOutput => {
  const logoPaletteUrl = useMemo(() => resolveWorkspaceCompanyLogoUrl(workspace), [workspace]);

  const resolvedFonts = useMemo<ResolvedWorkspaceFont[]>(() => {
    const fonts = workspace.websiteBranding?.fonts || [];
    if (workspace.kind !== 'reference') {
      return [];
    }

    const workspaceId = workspace.workspaceId?.trim();
    if (!workspaceId) {
      return [];
    }

    const resolved: ResolvedWorkspaceFont[] = [];
    for (const [index, font] of fonts.entries()) {
      const sourceUrl = resolveWorkspaceBrandingAssetUrl(workspace, font.path);
      if (!sourceUrl) {
        continue;
      }
      resolved.push({
        family: `${FONT_FACE_PREFIX}-${workspaceId}-${index}`,
        sourceUrl,
        weight: font.weight?.trim() || undefined,
        style: font.style?.trim() || undefined,
      });
    }
    return resolved;
  }, [workspace]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    let cancelled = false;
    const rootStyle = document.documentElement.style;

    if (resolvedFonts.length === 0 || typeof FontFace === 'undefined') {
      rootStyle.removeProperty('--aglit-workspace-font-family');
      return;
    }

    const applyFonts = async () => {
      try {
        for (const font of resolvedFonts) {
          const fontFace = new FontFace(font.family, `url("${font.sourceUrl}")`, {
            ...(font.weight ? { weight: font.weight } : {}),
            ...(font.style ? { style: font.style } : {}),
          });
          const loaded = await fontFace.load();
          if (cancelled) {
            return;
          }
          document.fonts.add(loaded);
        }

        const primaryFont = resolvedFonts[0];
        if (!cancelled && primaryFont) {
          rootStyle.setProperty(
            '--aglit-workspace-font-family',
            `"${primaryFont.family}", ${DEFAULT_FONT_STACK}`
          );
        }
      } catch {
        if (!cancelled) {
          rootStyle.removeProperty('--aglit-workspace-font-family');
        }
      }
    };

    void applyFonts();

    return () => {
      cancelled = true;
    };
  }, [resolvedFonts]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    let cancelled = false;
    const rootStyle = document.documentElement.style;
    const paletteKeys = [
      '--aglit-theme-primary-rgb',
      '--aglit-theme-secondary-rgb',
      '--aglit-theme-app-bg',
      '--aglit-theme-bg-start',
      '--aglit-theme-bg-end',
      '--aglit-theme-sidebar-start',
      '--aglit-theme-sidebar-end',
      '--aglit-theme-text-gradient-start',
      '--aglit-theme-text-gradient-end',
    ];
    const clearPalette = () => {
      for (const key of paletteKeys) {
        rootStyle.removeProperty(key);
      }
    };
    const applyPalette = (palette: WorkspacePalette) => {
      rootStyle.setProperty('--aglit-theme-primary-rgb', palette.primaryRgb);
      rootStyle.setProperty('--aglit-theme-secondary-rgb', palette.secondaryRgb);
      rootStyle.setProperty('--aglit-theme-app-bg', palette.appBg);
      rootStyle.setProperty('--aglit-theme-bg-start', palette.bgStart);
      rootStyle.setProperty('--aglit-theme-bg-end', palette.bgEnd);
      rootStyle.setProperty('--aglit-theme-sidebar-start', palette.sidebarStart);
      rootStyle.setProperty('--aglit-theme-sidebar-end', palette.sidebarEnd);
      rootStyle.setProperty('--aglit-theme-text-gradient-start', palette.textGradientStart);
      rootStyle.setProperty('--aglit-theme-text-gradient-end', palette.textGradientEnd);
    };

    if (workspace.kind !== 'reference') {
      clearPalette();
      return;
    }

    const applyFallbackPalette = () => {
      const paletteKey = resolveWorkspacePaletteKey(workspace);
      if (!paletteKey) {
        clearPalette();
        return;
      }
      applyPalette(WORKSPACE_PALETTES[paletteKey]);
    };

    if (!logoPaletteUrl) {
      applyFallbackPalette();
      return;
    }

    const cachedPalette = extractedPaletteCache.get(logoPaletteUrl);
    if (cachedPalette !== undefined) {
      if (cachedPalette) {
        applyPalette(cachedPalette);
      } else {
        applyFallbackPalette();
      }
      return;
    }

    const applyExtractedLogoPalette = async () => {
      try {
        const extracted = await extractWorkspacePaletteFromLogo(logoPaletteUrl);
        extractedPaletteCache.set(logoPaletteUrl, extracted);
        if (cancelled) {
          return;
        }
        if (extracted) {
          applyPalette(extracted);
          return;
        }
        applyFallbackPalette();
      } catch {
        extractedPaletteCache.set(logoPaletteUrl, null);
        if (!cancelled) {
          applyFallbackPalette();
        }
      }
    };

    void applyExtractedLogoPalette();

    return () => {
      cancelled = true;
    };
  }, [logoPaletteUrl, workspace]);

  return {
    backgroundLayer: undefined,
    fontFamily:
      resolvedFonts.length > 0
        ? `var(--aglit-workspace-font-family, ${DEFAULT_FONT_STACK})`
        : undefined,
  };
};
