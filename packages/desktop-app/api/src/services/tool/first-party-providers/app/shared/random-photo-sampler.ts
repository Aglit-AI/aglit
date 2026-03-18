import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';

type PhotoCandidate = {
  filePath: string;
  mtimeMs: number;
};

export type RandomPhotoSample = {
  filePath: string;
  assetUrl?: string;
  location?: string;
  locationLabel?: string;
  caption?: string;
  modifiedAt: string;
};

export type SampleRandomPhotosOptions = {
  count?: number;
  includeAssetUrl?: boolean;
  thumbnails?: boolean;
  assetMode?: 'thumbnail' | 'full' | 'raw';
  thumbnailMaxSize?: number;
  thumbnailQuality?: number;
  preferRecent?: boolean;
  discoveryMaxDirectories?: number;
  discoveryMaxCandidates?: number;
};

const PHOTO_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.heic',
  '.heif',
  '.gif',
  '.bmp',
  '.tiff',
  '.tif',
]);

const PHOTO_MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
};

const GENERIC_FOLDER_NAMES = new Set([
  'photos',
  'pictures',
  'camera roll',
  'originals',
  'proxies',
  'thumbshigh',
  'thumbslow',
  'onedrive',
  'icloud photos',
  'photolibrary',
  'photos library.photoslibrary',
]);

const HIDDEN_DIRECTORY_SUFFIXES = ['.photoslibrary'];

const SENSITIVE_PATH_HINTS = [
  'funeral',
  'memorial',
  'obituary',
  'cemetery',
  'cremation',
  'casket',
  'grave',
  'private',
  'intimate',
  'boudoir',
  'nude',
  'nudes',
  'nsfw',
  'explicit',
  'secret',
  'confidential',
  'hidden',
];

const MAX_DIRECTORY_VISITS = 1200;
const MAX_CANDIDATES = 320;
const MAX_DEPTH = 8;
const MAX_CANDIDATE_MULTIPLIER = 4;
const ROOTS_CACHE_TTL_MS = 30 * 60 * 1000;
const CANDIDATES_CACHE_TTL_MS = 5 * 60 * 1000;
const EMPTY_CANDIDATES_CACHE_TTL_MS = 20 * 1000;
const ASSET_PREVIEW_CACHE_TTL_MS = 30 * 60 * 1000;
const ASSET_PREVIEW_CACHE_LIMIT = 64;
const RECENCY_HALF_LIFE_DAYS = 45;
const MIN_RECENCY_WEIGHT = 0.45;
const MAX_RECENCY_WEIGHT = 1;

const DEFAULT_THUMBNAIL_MAX_SIZE = 560;
const DEFAULT_THUMBNAIL_QUALITY = 72;
const DEFAULT_FULL_PREVIEW_MAX_SIZE = 2048;
const DEFAULT_FULL_PREVIEW_QUALITY = 88;

let photoRootsCache: { roots: string[]; expiresAt: number } | null = null;
let photoRootsPromise: Promise<string[]> | null = null;
const candidateCache = new Map<
  string,
  {
    candidates: PhotoCandidate[];
    expiresAt: number;
  }
>();
const candidateCollectionPromises = new Map<string, Promise<PhotoCandidate[]>>();
const assetPreviewCache = new Map<string, { dataUrl: string; expiresAt: number }>();
const inflightAssetPreviewFetches = new Map<string, Promise<string | null>>();

const clamp = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.floor(value)));
};

const isPhotoFile = (filePath: string): boolean =>
  PHOTO_EXTENSIONS.has(path.extname(filePath).toLowerCase());

const isHiddenEntryName = (name: string): boolean => name.startsWith('.');

const uniquePaths = (values: readonly string[]): string[] =>
  values
    .map(value => path.resolve(value))
    .filter((value, index, items) => items.indexOf(value) === index);

const shuffle = <T>(values: readonly T[]): T[] => {
  const next = [...values];
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
  }
  return next;
};

const directoryExists = async (directoryPath: string): Promise<boolean> => {
  try {
    return (await fs.stat(directoryPath)).isDirectory();
  } catch {
    return false;
  }
};

const isPermissionDeniedError = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EPERM' || code === 'EACCES';
};

const normalizeSamplerPath = (targetPath: string): string =>
  path.resolve(targetPath).replace(/\\/g, '/').toLowerCase();

const isMacPhotosDataRootPath = (targetPath: string): boolean => {
  const normalized = normalizeSamplerPath(targetPath);
  return (
    normalized.includes('/photos library.photoslibrary/originals') ||
    normalized.includes('/photos library.photoslibrary/scopes') ||
    normalized.includes('/photos library.photoslibrary/resources/derivatives/masters')
  );
};

const inspectPhotoRootReadability = async (
  roots: readonly string[]
): Promise<{
  existingRoots: string[];
  readableRoots: string[];
  deniedRoots: string[];
}> => {
  const existingRoots: string[] = [];
  const readableRoots: string[] = [];
  const deniedRoots: string[] = [];

  for (const root of roots) {
    const normalizedRoot = path.resolve(root);
    let stat: import('fs').Stats;
    try {
      stat = await fs.stat(normalizedRoot);
    } catch (error) {
      if (isPermissionDeniedError(error)) {
        deniedRoots.push(normalizedRoot);
      }
      continue;
    }

    if (!stat.isDirectory()) {
      continue;
    }

    existingRoots.push(normalizedRoot);

    try {
      await fs.readdir(normalizedRoot);
      readableRoots.push(normalizedRoot);
    } catch (error) {
      if (isPermissionDeniedError(error)) {
        deniedRoots.push(normalizedRoot);
      }
    }
  }

  return {
    existingRoots: uniquePaths(existingRoots),
    readableRoots: uniquePaths(readableRoots),
    deniedRoots: uniquePaths(deniedRoots),
  };
};

const listDirectoriesByPrefix = async (parentPath: string, prefix: string): Promise<string[]> => {
  try {
    const entries = await fs.readdir(parentPath, { withFileTypes: true });
    return entries
      .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
      .map(entry => path.join(parentPath, entry.name));
  } catch {
    return [];
  }
};

const listChildDirectories = async (parentPath: string): Promise<string[]> => {
  try {
    const entries = await fs.readdir(parentPath, { withFileTypes: true });
    return entries
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(parentPath, entry.name));
  } catch {
    return [];
  }
};

const resolveWindowsGooglePhotosRoots = (home: string): string[] => {
  const configuredRoots = [
    path.join(home, 'My Drive', 'Google Photos'),
    path.join(home, 'Google Drive', 'My Drive', 'Google Photos'),
    path.join(home, 'Google Drive', 'Google Photos'),
  ];

  const streamedDriveRoots: string[] = [];
  for (const driveLetter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    streamedDriveRoots.push(`${driveLetter}:\\My Drive\\Google Photos`);
    streamedDriveRoots.push(`${driveLetter}:\\Google Photos`);
  }

  return uniquePaths([...configuredRoots, ...streamedDriveRoots]);
};

const resolveWindowsMobilePhotoRoots = (home: string): string[] => {
  const picturesRoot = path.join(home, 'Pictures');
  const oneDrivePicturesRoot = path.join(home, 'OneDrive', 'Pictures');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return uniquePaths([
    path.join(picturesRoot, 'Saved Pictures'),
    path.join(picturesRoot, 'Imports'),
    path.join(picturesRoot, 'Imported'),
    path.join(picturesRoot, 'iCloud Photos', 'Downloads'),
    path.join(picturesRoot, 'iCloud Photos', 'Shared'),
    path.join(picturesRoot, 'Apple Photos'),
    path.join(oneDrivePicturesRoot, 'Saved Pictures'),
    path.join(oneDrivePicturesRoot, 'Camera Roll'),
    path.join(oneDrivePicturesRoot, 'iCloud Photos', 'Downloads'),
    path.join(oneDrivePicturesRoot, 'iCloud Photos', 'Shared'),
    path.join(oneDrivePicturesRoot, 'Android'),
    path.join(oneDrivePicturesRoot, 'iPhone'),
    path.join(
      localAppData,
      'Packages',
      'Microsoft.YourPhone_8wekyb3d8bbwe',
      'LocalCache',
      'PhotoStorage'
    ),
    path.join(
      localAppData,
      'Packages',
      'Microsoft.YourPhone_8wekyb3d8bbwe',
      'LocalCache',
      'ImageCache'
    ),
  ]);
};

const resolveMacGooglePhotosRoots = async (home: string): Promise<string[]> => {
  const cloudStorageRoots = await listDirectoriesByPrefix(
    path.join(home, 'Library', 'CloudStorage'),
    'GoogleDrive'
  );
  const volumeRoots = await listDirectoriesByPrefix('/Volumes', 'GoogleDrive');
  const driveRoots = [...cloudStorageRoots, ...volumeRoots];

  const googlePhotosRoots = driveRoots.flatMap(root => [
    path.join(root, 'My Drive', 'Google Photos'),
    path.join(root, 'Google Photos'),
  ]);

  return uniquePaths(googlePhotosRoots);
};

const resolveMacPhotosLibraryScopedOriginalRoots = async (home: string): Promise<string[]> => {
  const scopesRoot = path.join(home, 'Pictures', 'Photos Library.photoslibrary', 'scopes');
  const roots: string[] = [];
  try {
    const scopeEntries = await fs.readdir(scopesRoot, { withFileTypes: true });
    for (const entry of scopeEntries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const scopeName = entry.name.trim().toLowerCase();
      if (scopeName.includes('locked') || scopeName.includes('hidden')) {
        continue;
      }
      const scopedOriginals = path.join(scopesRoot, entry.name, 'originals');
      if (await directoryExists(scopedOriginals)) {
        roots.push(scopedOriginals);
      }
    }
  } catch {
    return [];
  }
  return uniquePaths(roots);
};

const resolveChromeOsPhotoRoots = async (home: string): Promise<string[]> => {
  const removableChildren = await listChildDirectories('/mnt/chromeos/removable');
  const removableRoots = removableChildren.flatMap(deviceRoot => [
    path.join(deviceRoot, 'DCIM'),
    path.join(deviceRoot, 'Pictures'),
  ]);
  return uniquePaths([
    path.join(home, 'Pictures'),
    path.join(home, 'DCIM'),
    path.join(home, 'Pictures', 'DCIM'),
    '/mnt/chromeos/MyFiles/DCIM',
    '/mnt/chromeos/MyFiles/Camera',
    '/mnt/chromeos/MyFiles/Pictures',
    '/mnt/chromeos/GoogleDrive/MyDrive/Google Photos',
    ...removableRoots,
  ]);
};

const buildPhotoRoots = async (): Promise<string[]> => {
  const home = os.homedir();

  if (process.platform === 'win32') {
    const picturesRoot = path.join(home, 'Pictures');
    const oneDriveRoot = path.join(home, 'OneDrive', 'Pictures');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return uniquePaths([
      path.join(picturesRoot, 'iCloud Photos', 'Photos'),
      path.join(picturesRoot, 'Camera Roll'),
      picturesRoot,
      oneDriveRoot,
      ...resolveWindowsMobilePhotoRoots(home),
      ...resolveWindowsGooglePhotosRoots(home),
      path.join(
        localAppData,
        'Packages',
        'AppleInc.iCloud_nzyj5cx40ttqa',
        'LocalCache',
        'Local',
        'Apple Inc',
        'iCloudPhotoLibrary',
        'ThumbsHigh'
      ),
      path.join(
        localAppData,
        'Packages',
        'AppleInc.iCloud_nzyj5cx40ttqa',
        'LocalCache',
        'Local',
        'Apple Inc',
        'iCloudPhotoLibrary',
        'ThumbsLow'
      ),
    ]);
  }

  if (process.platform === 'darwin') {
    const macGoogleRoots = await resolveMacGooglePhotosRoots(home);
    const scopedOriginals = await resolveMacPhotosLibraryScopedOriginalRoots(home);
    return uniquePaths([
      path.join(home, 'Pictures', 'Photos Library.photoslibrary', 'originals'),
      path.join(home, 'Pictures'),
      path.join(
        home,
        'Pictures',
        'Photos Library.photoslibrary',
        'resources',
        'derivatives',
        'masters'
      ),
      ...scopedOriginals,
      ...macGoogleRoots,
    ]);
  }

  return uniquePaths(await resolveChromeOsPhotoRoots(home));
};

const includesPathHint = (targetPath: string, hints: readonly string[]): boolean => {
  const normalizedParts = path
    .resolve(targetPath)
    .split(path.sep)
    .map(part => part.trim().toLowerCase())
    .filter(Boolean);
  return normalizedParts.some(part => hints.some(hint => part.includes(hint)));
};

const isLikelySensitivePhotoPath = (filePath: string): boolean =>
  includesPathHint(filePath, SENSITIVE_PATH_HINTS);

const isWithinAllowedRoot = (directoryPath: string, allowedRoots: readonly string[]): boolean => {
  const resolvedDirectoryPath = path.resolve(directoryPath);
  return allowedRoots.some(root => {
    const resolvedRoot = path.resolve(root);
    return (
      resolvedDirectoryPath === resolvedRoot ||
      resolvedDirectoryPath.startsWith(`${resolvedRoot}${path.sep}`)
    );
  });
};

const shouldAllowHiddenRoot = (directoryPath: string): boolean => {
  const normalizedParts = path
    .resolve(directoryPath)
    .split(path.sep)
    .map(part => part.trim().toLowerCase())
    .filter(Boolean);
  return normalizedParts.some(
    part =>
      isHiddenEntryName(part) || HIDDEN_DIRECTORY_SUFFIXES.some(suffix => part.endsWith(suffix))
  );
};

const isExcludedDirectoryPath = (
  directoryPath: string,
  allowedRoots: readonly string[] = []
): boolean => {
  if (isWithinAllowedRoot(directoryPath, allowedRoots)) {
    return false;
  }
  const normalizedParts = path
    .resolve(directoryPath)
    .split(path.sep)
    .map(part => part.trim().toLowerCase())
    .filter(Boolean);
  return normalizedParts.some(
    part =>
      isHiddenEntryName(part) || HIDDEN_DIRECTORY_SUFFIXES.some(suffix => part.endsWith(suffix))
  );
};

const collectPhotoCandidates = async (
  roots: readonly string[],
  options?: { maxDirectoryVisits?: number; maxCandidates?: number }
): Promise<PhotoCandidate[]> => {
  const maxDirectoryVisits = clamp(
    options?.maxDirectoryVisits ?? MAX_DIRECTORY_VISITS,
    40,
    MAX_DIRECTORY_VISITS
  );
  const maxCandidates = clamp(options?.maxCandidates ?? MAX_CANDIDATES, 20, MAX_CANDIDATES);
  const results: PhotoCandidate[] = [];
  const seenPaths = new Set<string>();
  const allowedRoots = roots.map(root => path.resolve(root)).filter(shouldAllowHiddenRoot);
  const existingRoots: string[] = [];
  for (const root of roots) {
    if (await directoryExists(root)) {
      const normalizedRoot = path.resolve(root);
      if (!isExcludedDirectoryPath(normalizedRoot, allowedRoots)) {
        existingRoots.push(normalizedRoot);
      }
    }
  }

  const stack = shuffle(uniquePaths(existingRoots)).map(dir => ({ dir, depth: 0 }));
  let visitedDirectories = 0;
  let visitedPhotos = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    if (visitedDirectories >= maxDirectoryVisits) {
      break;
    }
    visitedDirectories += 1;

    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of shuffle(entries)) {
      if (isHiddenEntryName(entry.name)) {
        continue;
      }

      const entryPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < MAX_DEPTH && !isExcludedDirectoryPath(entryPath, allowedRoots)) {
          stack.push({ dir: entryPath, depth: current.depth + 1 });
        }
        continue;
      }

      if (!entry.isFile() || !isPhotoFile(entryPath)) {
        continue;
      }
      if (isLikelySensitivePhotoPath(entryPath)) {
        continue;
      }

      const normalizedPath = path.resolve(entryPath);
      if (seenPaths.has(normalizedPath)) {
        continue;
      }

      let stat: import('fs').Stats;
      try {
        stat = await fs.stat(normalizedPath);
        if (!stat.isFile()) {
          continue;
        }
      } catch {
        continue;
      }

      seenPaths.add(normalizedPath);
      visitedPhotos += 1;

      const candidate: PhotoCandidate = {
        filePath: normalizedPath,
        mtimeMs: Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0,
      };

      if (results.length < maxCandidates) {
        results.push(candidate);
        continue;
      }
      const replacementIndex = Math.floor(Math.random() * visitedPhotos);
      if (replacementIndex < maxCandidates) {
        results[replacementIndex] = candidate;
      }
    }
  }

  return shuffle(results);
};

const getPhotoRootsCached = async (): Promise<string[]> => {
  const now = Date.now();
  if (photoRootsCache && photoRootsCache.expiresAt > now) {
    return photoRootsCache.roots;
  }
  if (photoRootsPromise) {
    return photoRootsPromise;
  }
  photoRootsPromise = buildPhotoRoots()
    .then(roots => {
      photoRootsCache = {
        roots,
        expiresAt: Date.now() + ROOTS_CACHE_TTL_MS,
      };
      return roots;
    })
    .finally(() => {
      photoRootsPromise = null;
    });
  return photoRootsPromise;
};

const buildCandidateCacheKey = (
  roots: readonly string[],
  options: { maxDirectoryVisits: number; maxCandidates: number }
): string => `${options.maxDirectoryVisits}:${options.maxCandidates}:${roots.join('|')}`;

const getPhotoCandidatesCached = async (
  roots: readonly string[],
  options: { maxDirectoryVisits: number; maxCandidates: number }
): Promise<PhotoCandidate[]> => {
  const now = Date.now();
  const cacheKey = buildCandidateCacheKey(roots, options);
  const cached = candidateCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.candidates;
  }

  const inflight = candidateCollectionPromises.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const collectionPromise = collectPhotoCandidates(roots, options)
    .then(candidates => {
      const ttlMs = candidates.length > 0 ? CANDIDATES_CACHE_TTL_MS : EMPTY_CANDIDATES_CACHE_TTL_MS;
      candidateCache.set(cacheKey, {
        candidates,
        expiresAt: Date.now() + ttlMs,
      });
      return candidates;
    })
    .finally(() => {
      candidateCollectionPromises.delete(cacheKey);
    });

  candidateCollectionPromises.set(cacheKey, collectionPromise);
  return collectionPromise;
};

const computeRecencyWeight = (mtimeMs: number, nowMs: number): number => {
  if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) {
    return MIN_RECENCY_WEIGHT;
  }
  const ageDays = Math.max(0, (nowMs - mtimeMs) / (1000 * 60 * 60 * 24));
  const decay = Math.exp(-ageDays / RECENCY_HALF_LIFE_DAYS);
  return MIN_RECENCY_WEIGHT + (MAX_RECENCY_WEIGHT - MIN_RECENCY_WEIGHT) * decay;
};

const sampleCandidatesWithRecencyBias = (
  candidates: readonly PhotoCandidate[],
  targetCount: number
): PhotoCandidate[] => {
  if (targetCount >= candidates.length) {
    return shuffle(candidates);
  }
  const remaining = [...candidates];
  const sampled: PhotoCandidate[] = [];
  const nowMs = Date.now();
  while (remaining.length > 0 && sampled.length < targetCount) {
    const weights = remaining.map(candidate => computeRecencyWeight(candidate.mtimeMs, nowMs));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
      sampled.push(remaining.pop()!);
      continue;
    }
    let cursor = Math.random() * totalWeight;
    let chosenIndex = weights.length - 1;
    for (let index = 0; index < weights.length; index += 1) {
      cursor -= weights[index]!;
      if (cursor <= 0) {
        chosenIndex = index;
        break;
      }
    }
    sampled.push(remaining.splice(chosenIndex, 1)[0]!);
  }
  return sampled;
};

const buildLocationLabel = (filePath: string): string | undefined => {
  const parts = filePath
    .split(path.sep)
    .map(part => part.trim())
    .filter(Boolean)
    .filter(part => !GENERIC_FOLDER_NAMES.has(part.toLowerCase()));
  const locationParts = parts.slice(-3, -1).filter(Boolean);
  if (locationParts.length === 0) {
    return undefined;
  }
  return locationParts.join(' / ');
};

const buildCaption = (filePath: string): string => {
  const stem = path.basename(filePath, path.extname(filePath)).replace(/[_-]+/g, ' ').trim();
  if (!stem) {
    return 'Library photo';
  }
  return stem.length > 48 ? `${stem.slice(0, 47).trimEnd()}...` : stem;
};

const toRawDataUrl = async (filePath: string): Promise<string | null> => {
  try {
    const extension = path.extname(filePath).toLowerCase();
    if (extension === '.heic' || extension === '.heif') {
      return null;
    }
    const mimeType = PHOTO_MIME_TYPES[extension] ?? 'image/jpeg';
    const fileBuffer = await fs.readFile(filePath);
    return `data:${mimeType};base64,${fileBuffer.toString('base64')}`;
  } catch {
    return null;
  }
};

const toJpegDataUrl = async (
  filePath: string,
  options: {
    maxSize: number;
    quality: number;
  }
): Promise<string | null> => {
  try {
    const jpegBuffer = await sharp(filePath, { failOnError: false })
      .rotate()
      .resize({
        width: options.maxSize,
        height: options.maxSize,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({
        quality: options.quality,
        mozjpeg: true,
      })
      .toBuffer();
    if (!jpegBuffer || jpegBuffer.length === 0) {
      return null;
    }
    return `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;
  } catch {
    return null;
  }
};

const toPreviewDataUrl = async (
  filePath: string,
  options: {
    mode: 'thumbnail' | 'full' | 'raw';
    thumbnailMaxSize: number;
    thumbnailQuality: number;
  }
): Promise<string | null> => {
  if (options.mode === 'raw') {
    return toRawDataUrl(filePath);
  }

  const maxSize =
    options.mode === 'thumbnail' ? options.thumbnailMaxSize : DEFAULT_FULL_PREVIEW_MAX_SIZE;
  const quality =
    options.mode === 'thumbnail' ? options.thumbnailQuality : DEFAULT_FULL_PREVIEW_QUALITY;
  const jpegDataUrl = await toJpegDataUrl(filePath, { maxSize, quality });
  if (jpegDataUrl) {
    return jpegDataUrl;
  }
  return toRawDataUrl(filePath);
};

const buildAssetPreviewCacheKey = (
  filePath: string,
  options: {
    mode: 'thumbnail' | 'full' | 'raw';
    thumbnailMaxSize: number;
    thumbnailQuality: number;
  }
): string =>
  `${path.resolve(filePath)}::${options.mode}::${options.thumbnailMaxSize}::${options.thumbnailQuality}`;

const getPreviewDataUrlCached = async (
  filePath: string,
  options: {
    mode: 'thumbnail' | 'full' | 'raw';
    thumbnailMaxSize: number;
    thumbnailQuality: number;
  }
): Promise<string | null> => {
  const cacheKey = buildAssetPreviewCacheKey(filePath, options);
  const now = Date.now();
  const cached = assetPreviewCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    // Refresh recency for simple LRU behavior.
    assetPreviewCache.delete(cacheKey);
    assetPreviewCache.set(cacheKey, cached);
    return cached.dataUrl;
  }

  const inflight = inflightAssetPreviewFetches.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const promise = toPreviewDataUrl(filePath, options)
    .then(dataUrl => {
      if (!dataUrl) {
        return null;
      }
      assetPreviewCache.set(cacheKey, {
        dataUrl,
        expiresAt: Date.now() + ASSET_PREVIEW_CACHE_TTL_MS,
      });
      while (assetPreviewCache.size > ASSET_PREVIEW_CACHE_LIMIT) {
        const oldestKey = assetPreviewCache.keys().next().value as string | undefined;
        if (!oldestKey) {
          break;
        }
        assetPreviewCache.delete(oldestKey);
      }
      return dataUrl;
    })
    .finally(() => {
      inflightAssetPreviewFetches.delete(cacheKey);
    });

  inflightAssetPreviewFetches.set(cacheKey, promise);
  return promise;
};

export async function sampleRandomPhotos(
  options?: SampleRandomPhotosOptions
): Promise<RandomPhotoSample[]> {
  const count = clamp(options?.count ?? 5, 1, 20);
  const includeAssetUrl = options?.includeAssetUrl !== false;
  const thumbnails = options?.thumbnails === true;
  const mode =
    options?.assetMode === 'raw' ||
    options?.assetMode === 'full' ||
    options?.assetMode === 'thumbnail'
      ? options.assetMode
      : thumbnails
        ? 'thumbnail'
        : 'full';
  const discoveryMaxDirectories = clamp(
    options?.discoveryMaxDirectories ?? MAX_DIRECTORY_VISITS,
    40,
    MAX_DIRECTORY_VISITS
  );
  const discoveryMaxCandidates = clamp(
    options?.discoveryMaxCandidates ?? MAX_CANDIDATES,
    20,
    MAX_CANDIDATES
  );
  const thumbnailMaxSize = clamp(
    options?.thumbnailMaxSize ?? DEFAULT_THUMBNAIL_MAX_SIZE,
    128,
    2048
  );
  const thumbnailQuality = clamp(options?.thumbnailQuality ?? DEFAULT_THUMBNAIL_QUALITY, 30, 95);

  const roots = await getPhotoRootsCached();
  const candidates = await getPhotoCandidatesCached(roots, {
    maxDirectoryVisits: discoveryMaxDirectories,
    maxCandidates: discoveryMaxCandidates,
  });
  if (candidates.length === 0) {
    if (process.platform === 'darwin') {
      const rootDiagnostics = await inspectPhotoRootReadability(roots);
      const photosDataExistingRoots = rootDiagnostics.existingRoots.filter(isMacPhotosDataRootPath);
      const photosDataReadableRoots = rootDiagnostics.readableRoots.filter(isMacPhotosDataRootPath);
      const photosDataDeniedRoots = rootDiagnostics.deniedRoots.filter(isMacPhotosDataRootPath);
      if (
        photosDataExistingRoots.length > 0 &&
        photosDataReadableRoots.length === 0 &&
        photosDataDeniedRoots.length > 0
      ) {
        console.warn(
          '[RandomPhotoSampler] macOS Photos data roots are unreadable (permission denied):',
          {
            deniedRoots: photosDataDeniedRoots,
          }
        );
        throw new Error('Photo library permission denied while scanning local photo roots.');
      }
      if (
        rootDiagnostics.existingRoots.length > 0 &&
        rootDiagnostics.readableRoots.length === 0 &&
        rootDiagnostics.deniedRoots.length > 0
      ) {
        console.warn(
          '[RandomPhotoSampler] Photo roots exist but are unreadable (permission denied):',
          {
            deniedRoots: rootDiagnostics.deniedRoots,
          }
        );
        throw new Error('Photo library permission denied while scanning local photo roots.');
      }
      if (rootDiagnostics.existingRoots.length === 0) {
        console.warn('[RandomPhotoSampler] No existing photo roots detected on this machine.', {
          scannedRootCount: roots.length,
        });
      }
    }
    return [];
  }

  const preferRecent = options?.preferRecent !== false;
  const prioritizedCandidates = preferRecent
    ? sampleCandidatesWithRecencyBias(
        candidates,
        Math.min(candidates.length, count * MAX_CANDIDATE_MULTIPLIER)
      )
    : shuffle(candidates).slice(0, Math.min(candidates.length, count * MAX_CANDIDATE_MULTIPLIER));
  const prioritizedPaths = new Set(prioritizedCandidates.map(candidate => candidate.filePath));
  const fallbackCandidates = shuffle(
    candidates.filter(candidate => !prioritizedPaths.has(candidate.filePath))
  );

  const sampled: RandomPhotoSample[] = [];
  for (const candidate of [...prioritizedCandidates, ...fallbackCandidates]) {
    let assetUrl: string | undefined;
    if (includeAssetUrl) {
      assetUrl =
        (await getPreviewDataUrlCached(candidate.filePath, {
          mode,
          thumbnailMaxSize,
          thumbnailQuality,
        })) ?? undefined;
      if (!assetUrl) {
        continue;
      }
    }

    sampled.push({
      filePath: candidate.filePath,
      ...(assetUrl ? { assetUrl } : {}),
      location: path.dirname(candidate.filePath),
      locationLabel: buildLocationLabel(candidate.filePath),
      caption: buildCaption(candidate.filePath),
      modifiedAt: new Date(candidate.mtimeMs || Date.now()).toISOString(),
    });

    if (sampled.length >= count) {
      break;
    }
  }

  return sampled;
}

export async function prewarmRandomPhotoSampler(options?: {
  discoveryMaxDirectories?: number;
  discoveryMaxCandidates?: number;
}): Promise<void> {
  const discoveryMaxDirectories = clamp(
    options?.discoveryMaxDirectories ?? 240,
    40,
    MAX_DIRECTORY_VISITS
  );
  const discoveryMaxCandidates = clamp(options?.discoveryMaxCandidates ?? 120, 20, MAX_CANDIDATES);

  const roots = await getPhotoRootsCached();
  await getPhotoCandidatesCached(roots, {
    maxDirectoryVisits: discoveryMaxDirectories,
    maxCandidates: discoveryMaxCandidates,
  });
}

export async function prewarmRandomPhotoRailAssets(options?: {
  count?: number;
  discoveryMaxDirectories?: number;
  discoveryMaxCandidates?: number;
}): Promise<void> {
  await sampleRandomPhotos({
    count: clamp(options?.count ?? 8, 1, 20),
    includeAssetUrl: true,
    assetMode: 'full',
    preferRecent: true,
    discoveryMaxDirectories: options?.discoveryMaxDirectories ?? 240,
    discoveryMaxCandidates: options?.discoveryMaxCandidates ?? 120,
  });
}
