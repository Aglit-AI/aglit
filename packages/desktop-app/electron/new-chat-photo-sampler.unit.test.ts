import { afterEach, describe, expect, it } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { sampleLibraryPhotosFromRoots } from './new-chat-photo-sampler';

describe('sampleLibraryPhotosFromRoots', () => {
  let tempRoot: string | null = null;

  afterEach(() => {
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
      tempRoot = null;
    }
  });

  it('samples beyond the most recent subset instead of repeating only the newest files', () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'new-chat-photo-sampler-'));
    const albumRoot = path.join(tempRoot, 'album');
    fs.mkdirSync(albumRoot, { recursive: true });

    const oldestFileNames = new Set<string>();
    for (let index = 0; index < 100; index += 1) {
      const fileName = `photo-${index.toString().padStart(3, '0')}.jpg`;
      const filePath = path.join(albumRoot, fileName);
      fs.writeFileSync(filePath, Buffer.from([0xff, 0xd8, 0xff, index % 256, 0xd9]));
      const modifiedAt = new Date(Date.UTC(2024, 0, 1, 0, 0, index));
      fs.utimesSync(filePath, modifiedAt, modifiedAt);
      if (index < 28) {
        oldestFileNames.add(fileName);
      }
    }

    const seenFileNames = new Set<string>();
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const batch = sampleLibraryPhotosFromRoots([albumRoot], { count: 12 });
      for (const photo of batch) {
        seenFileNames.add(path.basename(photo.filePath));
      }
    }

    expect([...seenFileNames].some(fileName => oldestFileNames.has(fileName))).toBe(true);
  });

  it('ignores hidden macOS photo library packages and dotfiles during sampling', () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'new-chat-photo-sampler-'));
    const picturesRoot = path.join(tempRoot, 'Pictures');
    const visibleAlbum = path.join(picturesRoot, 'Trips');
    const hiddenLibrary = path.join(picturesRoot, 'Photos Library.photoslibrary', 'originals');
    const hiddenDotDir = path.join(picturesRoot, '.cache');

    fs.mkdirSync(visibleAlbum, { recursive: true });
    fs.mkdirSync(hiddenLibrary, { recursive: true });
    fs.mkdirSync(hiddenDotDir, { recursive: true });

    const visiblePhotoPath = path.join(visibleAlbum, 'visible-photo.jpg');
    const hiddenLibraryPhotoPath = path.join(hiddenLibrary, 'hidden-library-photo.jpg');
    const hiddenDotPhotoPath = path.join(hiddenDotDir, 'hidden-dot-photo.jpg');

    for (const filePath of [visiblePhotoPath, hiddenLibraryPhotoPath, hiddenDotPhotoPath]) {
      fs.writeFileSync(filePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    }

    const batch = sampleLibraryPhotosFromRoots([picturesRoot], { count: 12 });
    const sampledFileNames = batch.map(photo => path.basename(photo.filePath));

    expect(sampledFileNames).toContain('visible-photo.jpg');
    expect(sampledFileNames).not.toContain('hidden-library-photo.jpg');
    expect(sampledFileNames).not.toContain('hidden-dot-photo.jpg');
  });

  it('allows explicit Apple Photos roots even though the package itself is hidden', () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'new-chat-photo-sampler-'));
    const explicitPhotosRoot = path.join(
      tempRoot,
      'Pictures',
      'Photos Library.photoslibrary',
      'originals',
      '2026'
    );
    fs.mkdirSync(explicitPhotosRoot, { recursive: true });

    const libraryPhotoPath = path.join(explicitPhotosRoot, 'library-photo.jpg');
    fs.writeFileSync(libraryPhotoPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const batch = sampleLibraryPhotosFromRoots([explicitPhotosRoot], { count: 12 });
    const sampledFileNames = batch.map(photo => path.basename(photo.filePath));

    expect(sampledFileNames).toContain('library-photo.jpg');
  });

  it('filters likely sensitive photos by path hints', () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'new-chat-photo-sampler-'));
    const picturesRoot = path.join(tempRoot, 'Pictures');
    const everydayAlbum = path.join(picturesRoot, 'Trips');
    const funeralAlbum = path.join(picturesRoot, 'Funeral');
    const privateAlbum = path.join(picturesRoot, 'Private');
    const sharedAlbum = path.join(picturesRoot, 'Shared');

    fs.mkdirSync(everydayAlbum, { recursive: true });
    fs.mkdirSync(funeralAlbum, { recursive: true });
    fs.mkdirSync(privateAlbum, { recursive: true });
    fs.mkdirSync(sharedAlbum, { recursive: true });

    fs.writeFileSync(path.join(everydayAlbum, 'visible-photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    fs.writeFileSync(path.join(funeralAlbum, 'funeral-photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    fs.writeFileSync(path.join(privateAlbum, 'private-photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    fs.writeFileSync(path.join(sharedAlbum, 'shared-photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const batch = sampleLibraryPhotosFromRoots([picturesRoot], { count: 12 });
    const sampledFileNames = batch.map(photo => path.basename(photo.filePath));

    expect(sampledFileNames).toContain('visible-photo.jpg');
    expect(sampledFileNames).toContain('shared-photo.jpg');
    expect(sampledFileNames).not.toContain('funeral-photo.jpg');
    expect(sampledFileNames).not.toContain('private-photo.jpg');
  });
});
