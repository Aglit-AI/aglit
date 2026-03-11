import { CallToolResult } from '@aglit-ai/types';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { BaseTool } from '../../../base-tool';
import { ToolExecutionContext } from '../../../../tool-provider-types';
import { sampleRandomPhotos } from '../../shared/random-photo-sampler';

const execFileAsync = promisify(execFile);

const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.bmp',
  '.tiff',
  '.tif',
  '.webp',
  '.heic',
]);

type DateRange = {
  start?: Date;
  end?: Date;
};

type PhotoEntry = {
  name: string;
  path: string;
  location: string;
  size: number;
  modifiedAt: Date;
};

export class WindowsPhotosTool extends BaseTool {
  get id(): string {
    return 'office_app_photos';
  }

  get name(): string {
    return 'office_app_photos';
  }

  get displayName(): string {
    return 'Photos';
  }

  get description(): string {
    return 'Search and manage photos from the Windows Pictures folder.';
  }

  get categories(): string[] {
    return ['Windows'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (process.platform !== 'win32') {
      return this.createErrorResult('Windows Photos tools are only available on Windows.');
    }

    const { action } = args ?? {};
    if (!action) {
      return this.createErrorResult('action is required');
    }

    switch (action) {
      case 'list':
        return this.listPhotos({
          sort: args.sort,
          thumbnails: args.thumbnails,
          limit: args.limit,
          thumbnailMaxSize: args.thumbnail_max_size,
          thumbnailQuality: args.thumbnail_quality,
        });
      case 'list_albums':
        return this.listAlbums();
      case 'create_album':
        return this.createAlbum(args.album_name);
      case 'add_to_album':
        return this.addToAlbum(args.photo_name, args.album_name);
      case 'get_recent_photos':
        return this.getRecentPhotos(args.limit);
      case 'get_random_photos':
        return this.getRandomPhotos(args.limit, false, args.thumbnail_max_size, args.thumbnail_quality);
      case 'get_random_photos_thumbnails':
        return this.getRandomPhotos(args.limit, true, args.thumbnail_max_size, args.thumbnail_quality);
      case 'search':
      case 'search_photos':
        return this.searchPhotos(args.query, args.date_range, args.limit);
      case 'get_photo_info':
        return this.getPhotoInfo(args.photo_name);
      case 'export_photo':
        return this.exportPhoto(args.photo_name, args.export_path);
      default:
        return this.createErrorResult(
          `Unsupported action: ${action}. Available actions: list, list_albums, create_album, add_to_album, get_recent_photos, get_random_photos, get_random_photos_thumbnails, search, search_photos, get_photo_info, export_photo.`
        );
    }
  }

  private async listPhotos(options: {
    sort?: unknown;
    thumbnails?: unknown;
    limit?: unknown;
    thumbnailMaxSize?: number;
    thumbnailQuality?: number;
  }): Promise<CallToolResult> {
    const normalizedSort =
      typeof options.sort === 'string' && options.sort.trim().length > 0
        ? options.sort.trim().toLowerCase()
        : 'recent';

    if (normalizedSort === 'recent') {
      return this.getRecentPhotos(options.limit as number | undefined);
    }

    if (normalizedSort === 'random') {
      return this.getRandomPhotos(
        options.limit as number | undefined,
        options.thumbnails === true,
        options.thumbnailMaxSize,
        options.thumbnailQuality
      );
    }

    return this.createErrorResult('Invalid sort value. Use "recent" or "random".');
  }

  private getPicturesRoot(): string {
    const home = os.homedir();
    return path.join(home, 'Pictures');
  }

  private async ensurePicturesRoot(): Promise<string> {
    const root = this.getPicturesRoot();
    try {
      const stat = await fs.stat(root);
      if (!stat.isDirectory()) {
        throw new Error('Pictures path is not a directory');
      }
      return root;
    } catch {
      throw new Error('Pictures folder not found. Unable to access photos.');
    }
  }

  private getPhotoLocation(filePath: string): string {
    return path.dirname(path.normalize(filePath));
  }

  private async listAlbums(): Promise<CallToolResult> {
    try {
      const root = await this.ensurePicturesRoot();
      const entries = await fs.readdir(root, { withFileTypes: true });
      const albums = entries
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .sort((a, b) => a.localeCompare(b));

      const message =
        albums.length > 0
          ? `📁 Albums in Pictures (${albums.length}):\n${albums
              .map((album, index) => `${index + 1}. ${album}`)
              .join('\n')}`
          : 'No albums found in the Pictures folder.';

      return this.createSuccessResult({ albums, success: true, operation: 'list_albums' }, message);
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private async createAlbum(albumName?: string): Promise<CallToolResult> {
    if (!albumName || typeof albumName !== 'string') {
      return this.createErrorResult('album_name is required for create_album');
    }

    try {
      const root = await this.ensurePicturesRoot();
      const albumPath = path.join(root, albumName);
      await fs.mkdir(albumPath, { recursive: true });
      return this.createSuccessResult(
        { albumPath, success: true, operation: 'create_album' },
        `✅ Created album: ${albumName}`
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private async addToAlbum(photoName?: string, albumName?: string): Promise<CallToolResult> {
    if (!photoName || !albumName) {
      return this.createErrorResult('photo_name and album_name are required for add_to_album');
    }

    try {
      const root = await this.ensurePicturesRoot();
      const albumPath = path.join(root, albumName);
      const albumStat = await fs.stat(albumPath).catch(() => null);
      if (!albumStat || !albumStat.isDirectory()) {
        return this.createErrorResult(`Album not found: ${albumName}`);
      }

      const sourcePath = await this.resolvePhotoPath(photoName, root);
      if (!sourcePath) {
        return this.createErrorResult(`Photo not found: ${photoName}`);
      }

      const destinationPath = path.join(albumPath, path.basename(sourcePath));
      await fs.copyFile(sourcePath, destinationPath);

      return this.createSuccessResult(
        { destinationPath, success: true, operation: 'add_to_album' },
        `✅ Added photo to album: ${albumName}`
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private async getRecentPhotos(limit?: number): Promise<CallToolResult> {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
    try {
      const root = await this.ensurePicturesRoot();
      const photos = await this.collectPhotos(root);
      const sorted = photos.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());
      const recent = sorted.slice(0, safeLimit);

      const message =
        recent.length > 0
          ? `🖼️ Recent photos (${recent.length}):\n${recent
              .map(
                (photo, index) =>
                  `${index + 1}. ${photo.name} — ${photo.modifiedAt.toLocaleString()}`
              )
              .join('\n')}`
          : 'No photos found in the Pictures folder.';

      return this.createSuccessResult(
        { photos: recent, success: true, operation: 'get_recent_photos' },
        message
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private async getRandomPhotos(
    limit?: number,
    thumbnails = false,
    thumbnailMaxSize?: number,
    thumbnailQuality?: number
  ): Promise<CallToolResult> {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 5, 20));
    try {
      const photos = await sampleRandomPhotos({
        count: safeLimit,
        thumbnails,
        thumbnailMaxSize:
          typeof thumbnailMaxSize === 'number' && Number.isFinite(thumbnailMaxSize)
            ? thumbnailMaxSize
            : undefined,
        thumbnailQuality:
          typeof thumbnailQuality === 'number' && Number.isFinite(thumbnailQuality)
            ? thumbnailQuality
            : undefined,
        preferRecent: true,
      });

      const operation = thumbnails ? 'get_random_photos_thumbnails' : 'get_random_photos';
      if (photos.length === 0) {
        return this.createSuccessResult(
          { photos: [], success: true, operation },
          thumbnails
            ? 'No random photos found for thumbnail sampling.'
            : 'No random photos found.'
        );
      }

      const messagePrefix = thumbnails
        ? `🖼️ Sampled ${photos.length} random photos with compressed thumbnails`
        : `🖼️ Sampled ${photos.length} random photos`;

      return this.createSuccessResult(
        { photos, success: true, operation },
        `${messagePrefix} (slight recency preference).`
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private async searchPhotos(
    query?: string,
    dateRangeRaw?: string,
    limit?: number
  ): Promise<CallToolResult> {
    if (!query || typeof query !== 'string') {
      return this.createErrorResult('query is required for search_photos');
    }

    const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 200));
    const dateRange = this.parseDateRange(dateRangeRaw);
    const queryLower = query.toLowerCase();

    try {
      const root = await this.ensurePicturesRoot();
      const fileMatchPhotos = await this.collectPhotos(root, {
        query: queryLower,
        dateRange,
      });
      const indexedPhotos = await this.searchPhotosViaWindowsIndex(
        root,
        query,
        safeLimit * 4,
        dateRange
      );

      const mergedByPath = new Map<string, PhotoEntry>();
      if (Array.isArray(indexedPhotos)) {
        for (const photo of indexedPhotos) {
          mergedByPath.set(photo.path.toLowerCase(), photo);
        }
      }
      for (const photo of fileMatchPhotos) {
        if (!mergedByPath.has(photo.path.toLowerCase())) {
          mergedByPath.set(photo.path.toLowerCase(), photo);
        }
      }

      const photos = Array.from(mergedByPath.values()).sort(
        (a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime()
      );
      const limited = photos.slice(0, safeLimit);
      const searchSource =
        Array.isArray(indexedPhotos) && indexedPhotos.length > 0
          ? 'windows-index + filesystem'
          : 'filesystem';

      const message =
        limited.length > 0
          ? `🔎 Found ${limited.length} photos matching "${query}" (${searchSource}):\n${limited
              .map(
                (photo, index) =>
                  `${index + 1}. ${photo.name} — ${photo.modifiedAt.toLocaleString()}`
              )
              .join('\n')}`
          : `No photos found matching "${query}".`;

      return this.createSuccessResult(
        { photos: limited, success: true, operation: 'search_photos' },
        message
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private async getPhotoInfo(photoName?: string): Promise<CallToolResult> {
    if (!photoName || typeof photoName !== 'string') {
      return this.createErrorResult('photo_name is required for get_photo_info');
    }

    try {
      const root = await this.ensurePicturesRoot();
      const photoPath = await this.resolvePhotoPath(photoName, root);
      if (!photoPath) {
        return this.createErrorResult(`Photo not found: ${photoName}`);
      }

      const stat = await fs.stat(photoPath);
      const info = {
        name: path.basename(photoPath),
        path: photoPath,
        location: this.getPhotoLocation(photoPath),
        size: stat.size,
        modifiedAt: stat.mtime,
      };

      return this.createSuccessResult(
        { photo: info, success: true, operation: 'get_photo_info' },
        `📷 ${info.name}\nSize: ${info.size} bytes\nModified: ${info.modifiedAt.toLocaleString()}`
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private async searchPhotosViaWindowsIndex(
    picturesRoot: string,
    query: string,
    limit: number,
    dateRange?: DateRange
  ): Promise<PhotoEntry[] | null> {
    const script = this.buildWindowsIndexSearchScript(picturesRoot, query, limit);

    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { maxBuffer: 5 * 1024 * 1024 }
      );

      const trimmed = (stdout ?? '').trim();
      if (!trimmed) {
        return [];
      }

      const parsed = JSON.parse(trimmed);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const dedupe = new Set<string>();
      const results: PhotoEntry[] = [];

      for (const row of rows) {
        const filePath = typeof row?.path === 'string' ? row.path.trim() : '';
        if (!filePath) {
          continue;
        }

        const normalizedPath = path.normalize(filePath);
        const key = normalizedPath.toLowerCase();
        if (dedupe.has(key)) {
          continue;
        }

        const extension = path.extname(normalizedPath).toLowerCase();
        if (!IMAGE_EXTENSIONS.has(extension)) {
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

        const modifiedAtRaw = row?.modifiedAt;
        const modifiedAtDate = new Date(modifiedAtRaw ?? stat.mtime);
        const modifiedAt = isNaN(modifiedAtDate.getTime()) ? stat.mtime : modifiedAtDate;

        if (dateRange && !this.matchesDateRange(modifiedAt, dateRange)) {
          continue;
        }

        dedupe.add(key);
        results.push({
          name:
            typeof row?.name === 'string' && row.name.trim().length > 0
              ? row.name.trim()
              : path.basename(normalizedPath),
          path: normalizedPath,
          location: this.getPhotoLocation(normalizedPath),
          size: stat.size,
          modifiedAt,
        });
      }

      results.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());
      return results;
    } catch {
      // Windows Search is optional; silently fall back to filesystem scanning.
      return null;
    }
  }

  private buildWindowsIndexSearchScript(
    picturesRoot: string,
    query: string,
    limit: number
  ): string {
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), 1000));
    const escapedRoot = this.escapePowerShellSingleQuotedString(picturesRoot);
    const escapedQuery = this.escapePowerShellSingleQuotedString(query);
    const extensionClause = Array.from(IMAGE_EXTENSIONS)
      .map(ext => `'${this.escapePowerShellSingleQuotedString(ext)}'`)
      .join(', ');

    return `
$ErrorActionPreference = 'Stop'
$root = '${escapedRoot}'
$query = '${escapedQuery}'
$top = ${safeLimit}
$scope = 'file:' + ($root -replace '\\\\', '/')
$sqlQuery = $query.Replace("'", "''")
$sqlLike = $sqlQuery.Replace('%', '[%]').Replace('_', '[_]').Replace('[', '[[]')
$sql = @"
SELECT TOP $top
  System.ItemPathDisplay AS ItemPathDisplay,
  System.ItemName AS ItemName,
  System.DateModified AS DateModified
FROM SYSTEMINDEX
WHERE SCOPE = '$scope'
  AND System.FileExtension IN (${extensionClause})
  AND (
    FREETEXT('$sqlQuery')
    OR System.ItemName LIKE '%$sqlLike%'
    OR System.Keywords LIKE '%$sqlLike%'
    OR System.Subject LIKE '%$sqlLike%'
    OR System.Comment LIKE '%$sqlLike%'
  )
ORDER BY System.DateModified DESC
"@

$connection = New-Object System.Data.OleDb.OleDbConnection("Provider=Search.CollatorDSO;Extended Properties='Application=Windows'")
$connection.Open()
$command = $connection.CreateCommand()
$command.CommandText = $sql
$adapter = New-Object System.Data.OleDb.OleDbDataAdapter($command)
$table = New-Object System.Data.DataTable
[void]$adapter.Fill($table)
$connection.Close()

$rows = foreach ($row in $table.Rows) {
  [PSCustomObject]@{
    path = [string]$row.ItemPathDisplay
    name = [string]$row.ItemName
    modifiedAt = if ($row.DateModified) { [DateTime]$row.DateModified } else { $null }
  }
}

$rows | ConvertTo-Json -Compress
`.trim();
  }

  private escapePowerShellSingleQuotedString(value: string): string {
    return value.replace(/'/g, "''");
  }

  private async exportPhoto(photoName?: string, exportPath?: string): Promise<CallToolResult> {
    if (!photoName || !exportPath) {
      return this.createErrorResult('photo_name and export_path are required for export_photo');
    }

    try {
      const root = await this.ensurePicturesRoot();
      const sourcePath = await this.resolvePhotoPath(photoName, root);
      if (!sourcePath) {
        return this.createErrorResult(`Photo not found: ${photoName}`);
      }

      const destination = await this.resolveExportPath(exportPath, sourcePath);
      await fs.copyFile(sourcePath, destination);

      return this.createSuccessResult(
        { destination, success: true, operation: 'export_photo' },
        `📤 Exported photo to ${destination}`
      );
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private async resolveExportPath(exportPath: string, sourcePath: string): Promise<string> {
    const normalized = path.resolve(exportPath);
    try {
      const stat = await fs.stat(normalized);
      if (stat.isDirectory()) {
        return path.join(normalized, path.basename(sourcePath));
      }
    } catch {
      // ignore and treat as file path
    }
    return normalized;
  }

  private async resolvePhotoPath(photoName: string, root: string): Promise<string | null> {
    const normalized = path.normalize(photoName);
    if (path.isAbsolute(normalized)) {
      try {
        const stat = await fs.stat(normalized);
        return stat.isFile() ? normalized : null;
      } catch {
        return null;
      }
    }

    const candidate = path.join(root, normalized);
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) {
        return candidate;
      }
    } catch {
      // fall through
    }

    const photos = await this.collectPhotos(root, {
      query: path.basename(photoName).toLowerCase(),
      limit: 1,
    });
    return photos[0]?.path ?? null;
  }

  private async collectPhotos(
    root: string,
    options?: { query?: string; dateRange?: DateRange; limit?: number }
  ): Promise<PhotoEntry[]> {
    const results: PhotoEntry[] = [];
    const query = options?.query;
    const dateRange = options?.dateRange;
    const limit = options?.limit;
    const maxDepth = 6;

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (limit && results.length >= limit) {
        return;
      }
      if (depth > maxDepth) {
        return;
      }

      let entries: Array<import('fs').Dirent> = [];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (limit && results.length >= limit) {
          break;
        }

        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(fullPath, depth + 1);
          continue;
        }

        if (!entry.isFile()) {
          continue;
        }

        const extension = path.extname(entry.name).toLowerCase();
        if (!IMAGE_EXTENSIONS.has(extension)) {
          continue;
        }

        if (query && !entry.name.toLowerCase().includes(query)) {
          continue;
        }

        let stat: import('fs').Stats;
        try {
          stat = await fs.stat(fullPath);
        } catch {
          continue;
        }

        if (dateRange && !this.matchesDateRange(stat.mtime, dateRange)) {
          continue;
        }

        results.push({
          name: entry.name,
          path: fullPath,
          location: this.getPhotoLocation(fullPath),
          size: stat.size,
          modifiedAt: stat.mtime,
        });
      }
    };

    await walk(root, 0);
    return results;
  }

  private parseDateRange(raw?: string): DateRange | undefined {
    if (!raw || typeof raw !== 'string') {
      return undefined;
    }

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const rawLower = raw.toLowerCase().trim();

    if (rawLower === 'all') {
      return undefined;
    }

    if (rawLower === 'today') {
      const end = new Date(todayStart);
      end.setDate(end.getDate() + 1);
      return { start: todayStart, end };
    }

    if (rawLower === 'this_week') {
      const day = todayStart.getDay();
      const start = new Date(todayStart);
      start.setDate(start.getDate() - day);
      const end = new Date(start);
      end.setDate(end.getDate() + 7);
      return { start, end };
    }

    if (rawLower === 'this_month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      return { start, end };
    }

    if (rawLower === 'this_year') {
      const start = new Date(now.getFullYear(), 0, 1);
      const end = new Date(now.getFullYear() + 1, 0, 1);
      return { start, end };
    }

    if (rawLower.includes(' to ')) {
      const [startRaw, endRaw] = rawLower.split(' to ').map(value => value.trim());
      const start = new Date(startRaw);
      const end = new Date(endRaw);
      if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
        end.setHours(23, 59, 59, 999);
        return { start, end };
      }
    }

    return undefined;
  }

  private matchesDateRange(date: Date, range: DateRange): boolean {
    if (!range.start && !range.end) {
      return true;
    }
    if (range.start && date < range.start) {
      return false;
    }
    if (range.end && date > range.end) {
      return false;
    }
    return true;
  }
}
