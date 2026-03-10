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

const PHOTO_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const PHOTO_MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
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

const resolveWindowsGooglePhotosRoots = (home: string): string[] => {
  const configuredRoots = [
    path.join(home, 'My Drive', 'Google Photos'),
    path.join(home, 'Google Drive', 'My Drive', 'Google Photos'),
    path.join(home, 'Google Drive', 'Google Photos'),
  ];

  const streamedDriveRoots: string[] = [];
  for (const driveLetter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
    streamedDriveRoots.push(`${driveLetter}:\\My Drive\\Google Photos`);
    streamedDriveRoots.push(`${driveLetter}:\\Google Photos`);
  }

  return uniquePaths([...configuredRoots, ...streamedDriveRoots]);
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
      path.join(home, 'Pictures', 'Photos Library.photoslibrary', 'resources', 'proxies'),
      ...resolveMacGooglePhotosRoots(home),
    ]);
  }

  return [path.join(home, 'Pictures')];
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
    const mimeType = PHOTO_MIME_TYPES[extension];
    if (!mimeType) {
      return null;
    }
    const fileBuffer = fs.readFileSync(filePath);
    return `data:${mimeType};base64,${fileBuffer.toString('base64')}`;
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
  for (const candidate of shuffle(candidates).slice(0, count)) {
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
  }
  return sampled;
}

export function sampleRecentLibraryPhotos(options?: SamplePhotoLibraryOptions): SampledPhoto[] {
  return sampleLibraryPhotosFromRoots(buildPhotoRoots(), options);
}
