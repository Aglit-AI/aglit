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

const directoryExists = (targetPath: string): boolean => {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
};

const buildPhotoRoots = (): string[] => {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const picturesRoot = path.join(home, 'Pictures');
    const oneDriveRoot = path.join(home, 'OneDrive', 'Pictures');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(picturesRoot, 'iCloud Photos', 'Photos'),
      path.join(picturesRoot, 'Camera Roll'),
      picturesRoot,
      oneDriveRoot,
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
    ];
  }

  if (process.platform === 'darwin') {
    return [
      path.join(home, 'Pictures', 'Photos Library.photoslibrary', 'originals'),
      path.join(home, 'Pictures'),
      path.join(home, 'Pictures', 'Photos Library.photoslibrary', 'resources', 'proxies'),
    ];
  }

  return [path.join(home, 'Pictures')];
};

const isPhotoFile = (filePath: string): boolean => {
  const extension = path.extname(filePath).toLowerCase();
  return PHOTO_EXTENSIONS.has(extension);
};

const collectPhotoCandidates = (roots: string[]): PhotoCandidate[] => {
  const results: PhotoCandidate[] = [];
  const stack = roots.filter(directoryExists).map(root => ({ dir: root, depth: 0 }));
  let visitedDirectories = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    if (visitedDirectories >= MAX_DIRECTORY_VISITS || results.length >= MAX_CANDIDATES) {
      break;
    }

    visitedDirectories += 1;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (results.length >= MAX_CANDIDATES) {
        break;
      }
      const entryPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < MAX_DEPTH) {
          stack.push({ dir: entryPath, depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile() || !isPhotoFile(entryPath)) {
        continue;
      }
      try {
        const stats = fs.statSync(entryPath);
        results.push({
          filePath: entryPath,
          mtimeMs: Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : 0,
        });
      } catch {
        continue;
      }
    }
  }

  return results.sort((a, b) => b.mtimeMs - a.mtimeMs);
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
    return 'Recent library photo';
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

export function sampleRecentLibraryPhotos(options?: SamplePhotoLibraryOptions): SampledPhoto[] {
  const count = Math.max(1, Math.min(12, Math.floor(options?.count ?? 5)));
  const candidates = collectPhotoCandidates(buildPhotoRoots());
  if (candidates.length === 0) {
    return [];
  }

  const recentPool = candidates.slice(0, Math.min(candidates.length, 72));
  const sampled: SampledPhoto[] = [];
  for (const candidate of shuffle(recentPool).slice(0, count)) {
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
