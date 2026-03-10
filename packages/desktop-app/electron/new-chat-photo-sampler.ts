import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type SampledPhoto = {
  filePath: string;
  assetUrl: string;
  locationLabel?: string;
  caption?: string;
};

type SamplePhotoLibraryOptions = {
  count?: number;
};

type PhotoCandidate = {
  filePath: string;
  mtimeMs: number;
};

const PHOTO_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif']);
const PHOTO_MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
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
const MAX_DIRECTORY_VISITS = 1200;
const MAX_CANDIDATES = 320;
const MAX_DEPTH = 8;
const HIDDEN_DIRECTORY_SUFFIXES = ['.photoslibrary'];
const RECENCY_HALF_LIFE_DAYS = 45;
const MIN_RECENCY_WEIGHT = 0.45;
const MAX_RECENCY_WEIGHT = 1;
const MAX_CANDIDATE_MULTIPLIER = 4;
const EXCLUDED_MAC_PHOTOS_SCOPE_HINTS = ['locked', 'hidden'];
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

const directoryExists = (targetPath: string): boolean => {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
};

const listDirectoriesByPrefix = (parentPath: string, prefix: string): string[] => {
  try {
    return fs
      .readdirSync(parentPath, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
      .map(entry => path.join(parentPath, entry.name));
  } catch {
    return [];
  }
};

const listChildDirectories = (parentPath: string): string[] => {
  try {
    return fs
      .readdirSync(parentPath, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(parentPath, entry.name));
  } catch {
    return [];
  }
};

const uniquePaths = (paths: readonly string[]): string[] =>
  paths
    .map(candidate => path.resolve(candidate))
    .filter((candidate, index, items) => items.indexOf(candidate) === index);

const resolveMacGooglePhotosRoots = (home: string): string[] => {
  const cloudStorageRoots = listDirectoriesByPrefix(
    path.join(home, 'Library', 'CloudStorage'),
    'GoogleDrive'
  );
  const volumeRoots = listDirectoriesByPrefix('/Volumes', 'GoogleDrive');
  const driveRoots = [...cloudStorageRoots, ...volumeRoots];

  const googlePhotosRoots = driveRoots.flatMap(root => [
    path.join(root, 'My Drive', 'Google Photos'),
    path.join(root, 'Google Photos'),
  ]);

  return uniquePaths(googlePhotosRoots);
};

const resolveMacPhotosLibraryScopedOriginalRoots = (home: string): string[] => {
  const scopesRoot = path.join(home, 'Pictures', 'Photos Library.photoslibrary', 'scopes');
  const roots: string[] = [];
  try {
    const scopeEntries = fs.readdirSync(scopesRoot, { withFileTypes: true });
    for (const entry of scopeEntries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const scopeName = entry.name.trim().toLowerCase();
      if (EXCLUDED_MAC_PHOTOS_SCOPE_HINTS.some(hint => scopeName.includes(hint))) {
        continue;
      }
      const scopedOriginals = path.join(scopesRoot, entry.name, 'originals');
      if (directoryExists(scopedOriginals)) {
        roots.push(scopedOriginals);
      }
    }
  } catch {
    return [];
  }
  return uniquePaths(roots);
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

const resolveChromeOsPhotoRoots = (home: string): string[] => {
  const removableRoots = listChildDirectories('/mnt/chromeos/removable').flatMap(deviceRoot => [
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

const buildPhotoRoots = (): string[] => {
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
      ...resolveMacPhotosLibraryScopedOriginalRoots(home),
      ...resolveMacGooglePhotosRoots(home),
    ]);
  }

  return uniquePaths(resolveChromeOsPhotoRoots(home));
};

const isPhotoFile = (filePath: string): boolean => {
  const extension = path.extname(filePath).toLowerCase();
  return PHOTO_EXTENSIONS.has(extension);
};

const isHiddenEntryName = (name: string): boolean => name.startsWith('.');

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

const collectPhotoCandidates = (roots: readonly string[]): PhotoCandidate[] => {
  const results: PhotoCandidate[] = [];
  const seenPaths = new Set<string>();
  const allowedRoots = roots.map(root => path.resolve(root)).filter(shouldAllowHiddenRoot);
  const stack = shuffle(
    roots
      .filter(directoryExists)
      .filter(root => !isExcludedDirectoryPath(root, allowedRoots))
      .map(root => path.resolve(root))
      .filter((root, index, items) => items.indexOf(root) === index)
  ).map(root => ({ dir: root, depth: 0 }));
  let visitedDirectories = 0;
  let visitedPhotos = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    if (visitedDirectories >= MAX_DIRECTORY_VISITS) {
      break;
    }

    visitedDirectories += 1;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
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
      try {
        const stats = fs.statSync(entryPath);
        seenPaths.add(normalizedPath);
        visitedPhotos += 1;
        const candidate = {
          filePath: entryPath,
          mtimeMs: Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : 0,
        };
        if (results.length < MAX_CANDIDATES) {
          results.push(candidate);
          continue;
        }
        const replacementIndex = Math.floor(Math.random() * visitedPhotos);
        if (replacementIndex < MAX_CANDIDATES) {
          results[replacementIndex] = candidate;
        }
      } catch {
        continue;
      }
    }
  }

  return shuffle(results);
};

const shuffle = <T>(items: readonly T[]): T[] => {
  const next = [...items];
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
  }
  return next;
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

const toPreviewDataUrl = (filePath: string): string | null => {
  try {
    const extension = path.extname(filePath).toLowerCase();
    if (extension === '.heic' || extension === '.heif') {
      const jpegPreview = toJpegDataUrlWithNativeImage(filePath);
      if (jpegPreview) {
        return jpegPreview;
      }
    }
    const mimeType = PHOTO_MIME_TYPES[extension];
    if (!mimeType) {
      const jpegPreview = toJpegDataUrlWithNativeImage(filePath);
      if (jpegPreview) {
        return jpegPreview;
      }
      return null;
    }
    const fileBuffer = fs.readFileSync(filePath);
    return `data:${mimeType};base64,${fileBuffer.toString('base64')}`;
  } catch {
    return null;
  }
};

let cachedNativeImage:
  | { createFromPath: (filePath: string) => { isEmpty: () => boolean; toJPEG: (quality: number) => Buffer } }
  | null
  | undefined;

const resolveNativeImage = (): typeof cachedNativeImage => {
  if (cachedNativeImage !== undefined) {
    return cachedNativeImage;
  }
  try {
    // This module is also tested in pure Node where Electron APIs are unavailable.
    const electronModule = require('electron') as {
      nativeImage?: {
        createFromPath: (
          filePath: string
        ) => { isEmpty: () => boolean; toJPEG: (quality: number) => Buffer };
      };
    };
    cachedNativeImage =
      electronModule &&
      typeof electronModule === 'object' &&
      electronModule.nativeImage &&
      typeof electronModule.nativeImage.createFromPath === 'function'
        ? electronModule.nativeImage
        : null;
  } catch {
    cachedNativeImage = null;
  }
  return cachedNativeImage;
};

const toJpegDataUrlWithNativeImage = (filePath: string): string | null => {
  const nativeImage = resolveNativeImage();
  if (!nativeImage) {
    return null;
  }
  try {
    const image = nativeImage.createFromPath(filePath);
    if (!image || image.isEmpty()) {
      return null;
    }
    const jpegBuffer = image.toJPEG(85);
    if (!jpegBuffer || jpegBuffer.length === 0) {
      return null;
    }
    return `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;
  } catch {
    return null;
  }
};

export function sampleLibraryPhotosFromRoots(
  roots: readonly string[],
  options?: SamplePhotoLibraryOptions
): SampledPhoto[] {
  const count = Math.max(1, Math.min(12, Math.floor(options?.count ?? 5)));
  const candidates = collectPhotoCandidates(roots);
  if (candidates.length === 0) {
    return [];
  }

  const sampled: SampledPhoto[] = [];
  const prioritizedCandidates = sampleCandidatesWithRecencyBias(
    candidates,
    Math.min(candidates.length, count * MAX_CANDIDATE_MULTIPLIER)
  );
  const prioritizedPaths = new Set(prioritizedCandidates.map(candidate => candidate.filePath));
  const fallbackCandidates = shuffle(
    candidates.filter(candidate => !prioritizedPaths.has(candidate.filePath))
  );

  for (const candidate of [...prioritizedCandidates, ...fallbackCandidates]) {
    const assetUrl = toPreviewDataUrl(candidate.filePath);
    if (!assetUrl) {
      continue;
    }
    sampled.push({
      filePath: candidate.filePath,
      assetUrl,
      locationLabel: buildLocationLabel(candidate.filePath),
      caption: buildCaption(candidate.filePath),
    });
    if (sampled.length >= count) {
      break;
    }
  }
  return sampled;
}

export function sampleRecentLibraryPhotos(options?: SamplePhotoLibraryOptions): SampledPhoto[] {
  return sampleLibraryPhotosFromRoots(buildPhotoRoots(), options);
}
