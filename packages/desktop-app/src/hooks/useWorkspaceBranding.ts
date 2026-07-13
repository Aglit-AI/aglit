import type { CSSProperties } from 'react';

import { isDefaultWorkspace } from '@/components/aglit/aglitWorkspaceModel';
import {
  getDesktopLocalPackageResourceUrl,
  getScopedPackageResourceUrl,
  isRemoteAccessAuthReady,
  isRemoteChatPagePath,
  isRemoteAccessPagePath,
  resolveWorkspaceIconUrl,
} from '@/config/api';
import { buildWorkspaceReferenceAssetPath } from '@aglit-ai/types';

import { useEffect, useMemo, useState } from 'react';

const DEFAULT_FONT_STACK = '"Sora", "Manrope", "Inter Tight", "Segoe UI", sans-serif';
const FONT_FACE_PREFIX = 'AglitWorkspaceFont';
const WORKSPACE_COLOR_THEMES_ENABLED = false;
const extractedPaletteCache = new Map<string, WorkspacePalette | null>();
const XAI_WORKSPACE_PALETTE: WorkspacePalette = {
  primaryRgb: '196 203 212',
  secondaryRgb: '126 134 146',
  appBg: '#06080d',
  bgStart: '#11151c',
  bgEnd: '#05070b',
  sidebarStart: 'rgba(37, 42, 51, 0.9)',
  sidebarEnd: 'rgba(10, 12, 16, 0.72)',
  textGradientStart: '#f3f6fb',
  textGradientEnd: '#c3ccd8',
};

const KNOWN_WORKSPACE_PALETTES = new Map<string, WorkspacePalette>([
  ['xai-logo', XAI_WORKSPACE_PALETTE],
]);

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

const isRemoteSurfacePath = (pathname: string): boolean =>
  isRemoteAccessPagePath(pathname) ||
  isRemoteChatPagePath(pathname) ||
  pathname.startsWith('/devices/');

const shouldUseLocalWorkspaceBrandingAsset = (pathname: string): boolean => {
  if (!isRemoteSurfacePath(pathname)) {
    return true;
  }
  return false;
};

const resolveWorkspaceBrandingAssetUrl = (
  workspace: WorkspaceBrandingSource,
  relativePath: string | undefined
): string | undefined => {
  const workspaceId = getWorkspaceReferenceId(workspace);
  const normalizedPath = normalizeReferenceAssetRelativePath(relativePath);
  if (!workspaceId || !normalizedPath) {
    return undefined;
  }

  const path = buildWorkspaceReferenceAssetPath(workspaceId, normalizedPath);
  const pathname = typeof window !== 'undefined' ? window.location.pathname || '' : '';
  if (
    isRemoteSurfacePath(pathname) &&
    !shouldUseLocalWorkspaceBrandingAsset(pathname) &&
    !isRemoteAccessAuthReady()
  ) {
    return undefined;
  }
  return shouldUseLocalWorkspaceBrandingAsset(pathname)
    ? getDesktopLocalPackageResourceUrl(path)
    : getScopedPackageResourceUrl(path, workspaceId);
};

const resolveWorkspaceCompanyLogoUrl = (workspace: WorkspaceBrandingSource): string | undefined => {
  const workspaceId = getWorkspaceReferenceId(workspace);
  if (!workspaceId) {
    return undefined;
  }
  const pathname = typeof window !== 'undefined' ? window.location.pathname || '' : '';
  if (
    isRemoteSurfacePath(pathname) &&
    !shouldUseLocalWorkspaceBrandingAsset(pathname) &&
    !isRemoteAccessAuthReady()
  ) {
    return undefined;
  }
  return resolveWorkspaceIconUrl(workspaceId, workspace.companyLogoUrl) ?? undefined;
};

const lookupKnownWorkspacePalette = (
  workspace: WorkspaceBrandingSource,
  logoUrl: string | undefined
): WorkspacePalette | null => {
  const workspaceTokens = [
    workspace.companyId,
    workspace.companyName,
    workspace.slug,
    getWorkspaceReferenceId(workspace),
  ]
    .filter((value): value is string => typeof value === 'string')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);

  if (
    workspaceTokens.some(
      token =>
        token === 'x.ai' ||
        token === 'xai' ||
        token.includes('xai') ||
        token.includes('x.ai') ||
        token === '46fb942c6f30c888a746928b04a33b7a'
    )
  ) {
    return XAI_WORKSPACE_PALETTE;
  }

  if (!logoUrl) {
    return null;
  }
  const normalized = logoUrl.trim().toLowerCase();
  for (const [token, palette] of KNOWN_WORKSPACE_PALETTES.entries()) {
    if (normalized.includes(token)) {
      return palette;
    }
  }
  return null;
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

const parseHexColor = (value: string | undefined): Rgb | null => {
  if (!value) {
    return null;
  }
  const normalized = value.trim().replace(/^#/, '');
  const expanded =
    normalized.length === 3
      ? normalized
          .split('')
          .map(channel => `${channel}${channel}`)
          .join('')
      : normalized;
  if (!/^[0-9a-f]{6}$/i.test(expanded)) {
    return null;
  }
  return {
    r: Number.parseInt(expanded.slice(0, 2), 16),
    g: Number.parseInt(expanded.slice(2, 4), 16),
    b: Number.parseInt(expanded.slice(4, 6), 16),
  };
};

type Hsl = {
  h: number;
  s: number;
  l: number;
};

const getRgbChroma = (value: Rgb): number =>
  Math.max(value.r, value.g, value.b) - Math.min(value.r, value.g, value.b);

const toNeutralGray = (value: Rgb): Rgb => {
  const luminance = value.r * 0.2126 + value.g * 0.7152 + value.b * 0.0722;
  return { r: luminance, g: luminance, b: luminance };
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

const liftColorForDarkSurface = (
  value: Rgb,
  options?: {
    minLightness?: number;
    maxLightness?: number;
    saturationMul?: number;
  }
): Rgb => {
  const hsl = rgbToHsl(value);
  return hslToRgb({
    h: hsl.h,
    s: clampUnit(Math.max(hsl.s * (options?.saturationMul ?? 1), hsl.s > 0.08 ? 0.34 : 0)),
    l: Math.min(
      Math.max(hsl.l, options?.minLightness ?? 0.5),
      options?.maxLightness ?? 0.66
    ),
  });
};

const deriveWorkspacePaletteFromLogoColors = (
  primaryColor: Rgb,
  secondaryColor: Rgb
): WorkspacePalette => {
  const primaryInput = primaryColor;
  const secondaryInput = secondaryColor;
  const isNearMonochromeLogo = getRgbChroma(primaryInput) < 12 && getRgbChroma(secondaryInput) < 12;
  const normalizedPrimary = isNearMonochromeLogo ? toNeutralGray(primaryInput) : primaryInput;
  const normalizedSecondary = isNearMonochromeLogo ? toNeutralGray(secondaryInput) : secondaryInput;

  const primary = tuneColor(normalizedPrimary, {
    saturationMul: 0.9,
    lightnessMul: 0.58,
    lightnessAdd: -0.06,
  });
  const secondary = tuneColor(normalizedSecondary, {
    saturationMul: 0.88,
    lightnessMul: 0.56,
    lightnessAdd: -0.07,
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
  const primaryAccent = liftColorForDarkSurface(normalizedPrimary, {
    minLightness: 0.52,
    maxLightness: 0.62,
    saturationMul: 0.92,
  });
  const secondaryAccent = liftColorForDarkSurface(normalizedSecondary, {
    minLightness: 0.54,
    maxLightness: 0.64,
    saturationMul: 0.9,
  });
  const textStart = liftColorForDarkSurface(primaryAccent, {
    minLightness: 0.68,
    maxLightness: 0.78,
    saturationMul: 0.86,
  });
  const textEnd = liftColorForDarkSurface(secondaryAccent, {
    minLightness: 0.7,
    maxLightness: 0.8,
    saturationMul: 0.84,
  });
  const sidebarStart = mixRgb(primary, deepBase, 0.46);
  const sidebarEnd = mixRgb(secondary, deepBase, 0.62);

  return {
    primaryRgb: rgbToCss(primaryAccent),
    secondaryRgb: rgbToCss(secondaryAccent),
    appBg: rgbToHex(appBg),
    bgStart: rgbToHex(bgStart),
    bgEnd: rgbToHex(bgEnd),
    sidebarStart: rgbToRgba(sidebarStart, 0.88),
    sidebarEnd: rgbToRgba(sidebarEnd, 0.52),
    textGradientStart: rgbToHex(textStart),
    textGradientEnd: rgbToHex(textEnd),
  };
};

const resolveWorkspaceBrandPalette = (
  workspace: WorkspaceBrandingSource
): WorkspacePalette | null => {
  const brandColors = workspace.websiteBranding?.brandColors;
  const primary = parseHexColor(brandColors?.primary);
  if (!primary) {
    return null;
  }
  const secondary =
    parseHexColor(brandColors?.secondary) ??
    parseHexColor(brandColors?.accent) ??
    tuneColor(primary, { saturationMul: 0.9, lightnessMul: 0.9, lightnessAdd: -0.04 });
  return deriveWorkspacePaletteFromLogoColors(primary, secondary);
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

type WorkspaceBrandingOutput = {
  backgroundLayer?: string;
  fontFamily?: string;
};

type WorkspaceBrandingOptions = {
  defaultBackgroundUrl?: string;
};

type WorkspaceBrandingSource = {
  id?: string;
  workspaceId?: string;
  websiteBranding?: {
    brandColors?: {
      primary?: string;
      secondary?: string;
      accent?: string;
      textOnPrimary?: string;
    };
    background?: { path: string };
    fonts?: Array<{
      family: string;
      weight?: string;
      style?: string;
      path: string;
      sourceUrl?: string;
    }>;
  };
  companyId?: string;
  companyName?: string;
  companyLogoUrl?: string;
  slug?: string;
};

const getWorkspaceReferenceId = (workspace: WorkspaceBrandingSource): string | undefined => {
  const workspaceId = workspace.workspaceId?.trim();
  if (workspaceId) {
    return workspaceId;
  }
  const id = workspace.id?.trim();
  return id && !isDefaultWorkspace({ id }) ? id : undefined;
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

const sameWorkspacePalette = (
  current: WorkspacePalette | null,
  next: WorkspacePalette | null
): boolean => {
  if (current === next) return true;
  if (!current || !next) return false;
  return (
    current.primaryRgb === next.primaryRgb &&
    current.secondaryRgb === next.secondaryRgb &&
    current.appBg === next.appBg &&
    current.bgStart === next.bgStart &&
    current.bgEnd === next.bgEnd &&
    current.sidebarStart === next.sidebarStart &&
    current.sidebarEnd === next.sidebarEnd &&
    current.textGradientStart === next.textGradientStart &&
    current.textGradientEnd === next.textGradientEnd
  );
};

export const useWorkspaceThemeStyle = (
  workspace: WorkspaceBrandingSource
): CSSProperties | undefined => {
  const logoPaletteUrl = useMemo(() => resolveWorkspaceCompanyLogoUrl(workspace), [workspace]);
  const [palette, setPalette] = useState<WorkspacePalette | null>(null);
  const updatePalette = (next: WorkspacePalette | null) => {
    setPalette(current => (sameWorkspacePalette(current, next) ? current : next));
  };

  useEffect(() => {
    let cancelled = false;

    if (!WORKSPACE_COLOR_THEMES_ENABLED) {
      return;
    }

    if (!getWorkspaceReferenceId(workspace)) {
      updatePalette(null);
      return;
    }

    const brandPalette = resolveWorkspaceBrandPalette(workspace);
    if (brandPalette) {
      updatePalette(brandPalette);
      return;
    }

    if (!logoPaletteUrl) {
      updatePalette(null);
      return;
    }

    const knownPalette = lookupKnownWorkspacePalette(workspace, logoPaletteUrl);
    if (knownPalette) {
      extractedPaletteCache.set(logoPaletteUrl, knownPalette);
      updatePalette(knownPalette);
      return;
    }

    const cachedPalette = extractedPaletteCache.get(logoPaletteUrl);
    if (cachedPalette !== undefined) {
      updatePalette(cachedPalette ?? null);
      return;
    }

    const applyExtractedLogoPalette = async () => {
      try {
        const extracted = await extractWorkspacePaletteFromLogo(logoPaletteUrl);
        extractedPaletteCache.set(logoPaletteUrl, extracted);
        if (!cancelled) {
          updatePalette(extracted ?? null);
        }
      } catch {
        extractedPaletteCache.set(logoPaletteUrl, null);
        if (!cancelled) {
          updatePalette(null);
        }
      }
    };

    void applyExtractedLogoPalette();

    return () => {
      cancelled = true;
    };
  }, [logoPaletteUrl, workspace]);

  return useMemo(() => (palette ? buildWorkspaceThemeStyle(palette) : undefined), [palette]);
};

export const useWorkspaceBranding = (
  workspace: WorkspaceBrandingSource,
  options?: WorkspaceBrandingOptions
): WorkspaceBrandingOutput => {
  const logoPaletteUrl = useMemo(() => resolveWorkspaceCompanyLogoUrl(workspace), [workspace]);
  const workspaceBackgroundUrl = useMemo(() => {
    if (!getWorkspaceReferenceId(workspace)) {
      return undefined;
    }
    return resolveWorkspaceBrandingAssetUrl(workspace, workspace.websiteBranding?.background?.path);
  }, [workspace]);
  const effectiveBackgroundUrl = workspaceBackgroundUrl ?? options?.defaultBackgroundUrl;

  const resolvedFonts = useMemo<ResolvedWorkspaceFont[]>(() => {
    const fonts = workspace.websiteBranding?.fonts || [];
    const workspaceId = getWorkspaceReferenceId(workspace);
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

    if (!WORKSPACE_COLOR_THEMES_ENABLED) {
      clearPalette();
      return;
    }

    if (!getWorkspaceReferenceId(workspace)) {
      clearPalette();
      return;
    }

    const brandPalette = resolveWorkspaceBrandPalette(workspace);
    if (brandPalette) {
      applyPalette(brandPalette);
      return;
    }

    if (!logoPaletteUrl) {
      clearPalette();
      return;
    }

    const knownPalette = lookupKnownWorkspacePalette(workspace, logoPaletteUrl);
    if (knownPalette) {
      extractedPaletteCache.set(logoPaletteUrl, knownPalette);
      applyPalette(knownPalette);
      return;
    }

    const cachedPalette = extractedPaletteCache.get(logoPaletteUrl);
    if (cachedPalette !== undefined) {
      if (cachedPalette) {
        applyPalette(cachedPalette);
      } else {
        clearPalette();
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
        clearPalette();
      } catch {
        extractedPaletteCache.set(logoPaletteUrl, null);
        if (!cancelled) {
          clearPalette();
        }
      }
    };

    void applyExtractedLogoPalette();

    return () => {
      cancelled = true;
    };
  }, [logoPaletteUrl, workspace]);

  return {
    backgroundLayer: effectiveBackgroundUrl
      ? `linear-gradient(180deg, rgba(2, 6, 23, 0.58), rgba(2, 6, 23, 0.78)), radial-gradient(circle at top right, rgba(255,255,255,0.05), transparent 30%), url("${effectiveBackgroundUrl.replace(/"/g, '\\"')}")`
      : undefined,
    fontFamily:
      resolvedFonts.length > 0
        ? `var(--aglit-workspace-font-family, ${DEFAULT_FONT_STACK})`
        : undefined,
  };
};
