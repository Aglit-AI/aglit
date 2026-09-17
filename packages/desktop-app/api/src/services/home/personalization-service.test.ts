/// <reference types="jest" />

import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { HOME_PERSONALIZATION_SESSION_ID } from '@aglit-ai/types';

const DEFAULT_SCOPE_ID = 'home-default-aglit';

let mockUserDataPath = path.join(os.tmpdir(), `aglit-personalization-${Date.now().toString(36)}`);

jest.mock('../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn(() => mockUserDataPath),
  },
}));

import { PersonalizationService } from './personalization-service';

describe('PersonalizationService', () => {
  let service: PersonalizationService;

  beforeEach(async () => {
    mockUserDataPath = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-personalization-'));
    service = new PersonalizationService();
  });

  afterEach(async () => {
    await fsPromises.rm(mockUserDataPath, { recursive: true, force: true });
  });

  it('reads personalization files that include a UTF-8 BOM', async () => {
    const filePath = path.join(
      mockUserDataPath,
      'agents',
      'root-agent',
      'sessions',
      HOME_PERSONALIZATION_SESSION_ID,
      'home-personalization.json'
    );

    await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
    await fsPromises.writeFile(
      filePath,
      '\uFEFF{\n  "version": 1,\n  "updatedAt": "2026-03-08T00:00:00.000Z",\n  "theme": {\n    "surfaceTint": "#123456"\n  }\n}\n',
      'utf-8'
    );

    await expect(service.read('root-agent')).resolves.toEqual({
      version: 1,
      updatedAt: '2026-03-08T00:00:00.000Z',
      theme: {
        surfaceTint: '#123456',
      },
    });
  });

  it('migrates the legacy root-agent home personalization into the default Aglit scope', async () => {
    const sourceDir = path.join(
      mockUserDataPath,
      'agents',
      'root-agent',
      'sessions',
      HOME_PERSONALIZATION_SESSION_ID
    );
    const backgroundDir = path.join(sourceDir, 'home', 'background');
    await fsPromises.mkdir(backgroundDir, { recursive: true });

    const legacyImagePath = path.join(backgroundDir, 'legacy.png');
    await fsPromises.writeFile(legacyImagePath, 'legacy-background', 'utf-8');
    await fsPromises.writeFile(
      path.join(sourceDir, 'home-personalization.json'),
      JSON.stringify(
        {
          version: 1,
          updatedAt: '2026-03-09T00:00:00.000Z',
          backgrounds: [
            {
              mediaType: 'image',
              filePath: legacyImagePath,
              assetUrl:
                '/session-assets/root-agent/home-personalization/home/background/legacy.png',
              provider: 'chatgpt',
              prompt: 'Migrated legacy wallpaper',
              source: 'photo_edit',
            },
          ],
        },
        null,
        2
      ),
      'utf-8'
    );

    const personalization = await service.read(DEFAULT_SCOPE_ID);
    expect(personalization?.backgrounds?.[0]).toMatchObject({
      mediaType: 'image',
      provider: 'chatgpt',
      sourceTypes: ['chatgpt'],
      prompt: 'Migrated legacy wallpaper',
      assetUrl: expect.stringContaining(
        `/session-assets/${DEFAULT_SCOPE_ID}/home-personalization/`
      ),
      filePath: expect.stringContaining(
        path.join('agents', DEFAULT_SCOPE_ID, 'sessions', HOME_PERSONALIZATION_SESSION_ID)
      ),
    });
  });

  it('keeps playable music entries while sanitizing generic titles on read', async () => {
    const filePath = path.join(
      mockUserDataPath,
      'agents',
      'root-agent',
      'sessions',
      HOME_PERSONALIZATION_SESSION_ID,
      'home-personalization.json'
    );

    await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
    await fsPromises.writeFile(
      filePath,
      JSON.stringify(
        {
          version: 1,
          updatedAt: '2026-03-08T00:00:00.000Z',
          backgrounds: [
            {
              mediaType: 'image',
              filePath: 'C:\\tmp\\plain-photo.png',
              assetUrl:
                '/session-assets/root-agent/home-personalization/home/background/plain-photo.png',
              provider: 'local',
            },
            {
              mediaType: 'image',
              filePath: 'C:\\tmp\\edited-photo.png',
              assetUrl:
                '/session-assets/root-agent/home-personalization/home/background/edited-photo.png',
              provider: 'chatgpt',
              prompt: 'Dreamy neon portrait from my camera roll',
              source: 'photo_edit',
            },
          ],
          music: [
            {
              filePath: 'C:\\tmp\\suno-audio.m4a',
              assetUrl: '/session-assets/root-agent/home-personalization/home/music/suno-audio.m4a',
              provider: 'suno',
              title: 'suno-audio',
            },
            {
              filePath: 'C:\\tmp\\gift-track.m4a',
              assetUrl: '/session-assets/root-agent/home-personalization/home/music/gift-track.m4a',
              provider: 'suno',
              title: 'Late Night Debugger',
              albumArtAssetUrl:
                '/session-assets/root-agent/home-personalization/home/music/album-art/gift-track.png',
            },
          ],
        },
        null,
        2
      ),
      'utf-8'
    );

    await expect(service.read('root-agent')).resolves.toEqual({
      version: 1,
      updatedAt: '2026-03-08T00:00:00.000Z',
      backgrounds: [
        {
          mediaType: 'image',
          filePath: 'C:\\tmp\\edited-photo.png',
          assetUrl:
            '/session-assets/root-agent/home-personalization/home/background/edited-photo.png',
          provider: 'chatgpt',
          sourceTypes: ['chatgpt'],
          prompt: 'Dreamy neon portrait from my camera roll',
          source: 'photo_edit',
        },
      ],
      music: [
        {
          filePath: 'C:\\tmp\\suno-audio.m4a',
          assetUrl: '/session-assets/root-agent/home-personalization/home/music/suno-audio.m4a',
          provider: 'suno',
          sourceTypes: ['suno'],
        },
        {
          filePath: 'C:\\tmp\\gift-track.m4a',
          assetUrl: '/session-assets/root-agent/home-personalization/home/music/gift-track.m4a',
          provider: 'suno',
          sourceTypes: ['suno'],
          title: 'Late Night Debugger',
          albumArtAssetUrl:
            '/session-assets/root-agent/home-personalization/home/music/album-art/gift-track.png',
        },
      ],
    });
  });

  it('appends new backgrounds ahead of existing ones instead of replacing the pack', async () => {
    const sourceDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-background-source-'));
    const firstSourcePath = path.join(sourceDir, 'first.png');
    const secondSourcePath = path.join(sourceDir, 'second.png');

    await fsPromises.writeFile(firstSourcePath, 'first-background', 'utf-8');
    await fsPromises.writeFile(secondSourcePath, 'second-background', 'utf-8');

    try {
      await service.setHomeBackgrounds({
        scopeId: 'root-agent',
        items: [
          {
            filePath: firstSourcePath,
            mediaType: 'image',
            prompt: 'First sentimental wallpaper remix',
            provider: 'chatgpt',
            source: 'photo_edit',
          },
        ],
      });

      const secondWrite = await service.setHomeBackgrounds({
        scopeId: 'root-agent',
        items: [
          {
            filePath: secondSourcePath,
            mediaType: 'image',
            prompt: 'Second sentimental wallpaper remix',
            provider: 'chatgpt',
            source: 'photo_edit',
          },
        ],
      });

      expect(secondWrite.backgrounds).toHaveLength(2);
      expect(secondWrite.backgrounds?.[0]).toMatchObject({
        mediaType: 'image',
        prompt: 'Second sentimental wallpaper remix',
        provider: 'chatgpt',
        sourceTypes: ['chatgpt'],
        source: 'photo_edit',
      });
      expect(secondWrite.backgrounds?.[1]).toMatchObject({
        mediaType: 'image',
        prompt: 'First sentimental wallpaper remix',
        provider: 'chatgpt',
        sourceTypes: ['chatgpt'],
        source: 'photo_edit',
      });
    } finally {
      await fsPromises.rm(sourceDir, { recursive: true, force: true });
    }
  });

  it('tracks processed photo/tool history and filters exact same photo-tool remixes', async () => {
    const sourceDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-history-source-'));
    const sourcePhotoPath = path.join(sourceDir, 'wedding-photo.jpg');
    const firstOutputPath = path.join(sourceDir, 'first-output.png');
    const secondOutputPath = path.join(sourceDir, 'second-output.png');

    await fsPromises.writeFile(sourcePhotoPath, 'source-photo', 'utf-8');
    await fsPromises.writeFile(firstOutputPath, 'first-output', 'utf-8');
    await fsPromises.writeFile(secondOutputPath, 'second-output', 'utf-8');

    try {
      const firstWrite = await service.setHomeBackgrounds({
        scopeId: 'root-agent',
        items: [
          {
            filePath: firstOutputPath,
            mediaType: 'image',
            prompt: 'Cubist wedding memory collage',
            provider: 'chatgpt',
            toolName: 'custom_web_chatgpt',
            source: 'photo_edit',
            originalPhotoFilePath: sourcePhotoPath,
          },
        ],
      });

      expect(firstWrite.backgrounds).toHaveLength(1);
      expect(firstWrite.backgroundHistory).toHaveLength(1);
      expect(firstWrite.backgroundHistory?.[0]).toMatchObject({
        originalPhotoFilePath: expect.stringContaining('background-original-1-'),
        provider: 'chatgpt',
        sourceTypes: ['chatgpt'],
        toolName: 'custom_web_chatgpt',
        source: 'photo_edit',
        mediaType: 'image',
      });

      const secondWrite = await service.setHomeBackgrounds({
        scopeId: 'root-agent',
        items: [
          {
            filePath: secondOutputPath,
            mediaType: 'image',
            prompt: 'Anime wedding memory collage',
            provider: 'chatgpt',
            toolName: 'custom_web_chatgpt',
            source: 'photo_edit',
            originalPhotoFilePath: sourcePhotoPath,
          },
        ],
      });

      expect(secondWrite.backgrounds).toHaveLength(1);
      expect(secondWrite.backgroundHistory).toHaveLength(1);

      const history = await service.getBackgroundHistory('root-agent', {
        toolName: 'custom_web_chatgpt',
      });
      expect(history).toHaveLength(1);
      expect(history[0]?.fingerprint).toContain('custom_web_chatgpt');
    } finally {
      await fsPromises.rm(sourceDir, { recursive: true, force: true });
    }
  });

  it('keeps deleted backgrounds removed across later refreshes for the same photo-tool combo', async () => {
    const sourceDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-delete-source-'));
    const sourcePhotoPath = path.join(sourceDir, 'portrait.jpg');
    const firstOutputPath = path.join(sourceDir, 'first-output.png');
    const secondOutputPath = path.join(sourceDir, 'second-output.png');

    await fsPromises.writeFile(sourcePhotoPath, 'source-photo', 'utf-8');
    await fsPromises.writeFile(firstOutputPath, 'first-output', 'utf-8');
    await fsPromises.writeFile(secondOutputPath, 'second-output', 'utf-8');

    try {
      const firstWrite = await service.setHomeBackgrounds({
        scopeId: 'root-agent',
        items: [
          {
            filePath: firstOutputPath,
            mediaType: 'image',
            prompt: 'Anime portrait wallpaper',
            provider: 'chatgpt',
            toolName: 'custom_web_chatgpt',
            source: 'photo_edit',
            originalPhotoFilePath: sourcePhotoPath,
          },
        ],
      });

      expect(firstWrite.backgrounds).toHaveLength(1);

      const removed = await service.removeHomeBackground({
        scopeId: 'root-agent',
        filePath: firstWrite.backgrounds?.[0]?.filePath,
      });

      expect(removed.backgrounds ?? []).toHaveLength(0);
      expect(removed.removedBackgroundFingerprints ?? []).toHaveLength(1);

      const secondWrite = await service.setHomeBackgrounds({
        scopeId: 'root-agent',
        items: [
          {
            filePath: secondOutputPath,
            mediaType: 'image',
            prompt: 'Another anime portrait wallpaper',
            provider: 'chatgpt',
            toolName: 'custom_web_chatgpt',
            source: 'photo_edit',
            originalPhotoFilePath: sourcePhotoPath,
          },
        ],
      });

      expect(secondWrite.backgrounds ?? []).toHaveLength(0);
      expect(secondWrite.removedBackgroundFingerprints ?? []).toHaveLength(1);
      expect(secondWrite.backgroundHistory ?? []).toHaveLength(1);
    } finally {
      await fsPromises.rm(sourceDir, { recursive: true, force: true });
    }
  });

  it('preserves explicit ordered source types for backgrounds and music', async () => {
    const sourceDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-source-types-'));
    const backgroundPath = path.join(sourceDir, 'background.png');
    const musicPath = path.join(sourceDir, 'track.m4a');

    await fsPromises.writeFile(backgroundPath, 'background', 'utf-8');
    await fsPromises.writeFile(musicPath, 'music', 'utf-8');

    try {
      const backgroundWrite = await service.setHomeBackgrounds({
        scopeId: 'root-agent',
        items: [
          {
            filePath: backgroundPath,
            mediaType: 'image',
            prompt: 'Festival poster remix',
            provider: 'chatgpt',
            imageGenProvider: 'ChatGPT',
            sourceTypes: ['ChatGPT', 'Grok', 'ChatGPT'],
            source: 'generated',
          },
        ],
      });

      expect(backgroundWrite.backgrounds?.[0]?.sourceTypes).toEqual(['ChatGPT', 'Grok']);

      const musicWrite = await service.setHomeMusic({
        scopeId: 'root-agent',
        items: [
          {
            filePath: musicPath,
            prompt: 'Warm Sunday reset song',
            title: 'Sunday Reset',
            provider: 'suno',
            sourceTypes: ['Suno', 'Spotify', 'Suno'],
          },
        ],
      });

      expect(musicWrite.music?.[0]?.sourceTypes).toEqual(['Suno', 'Spotify']);
    } finally {
      await fsPromises.rm(sourceDir, { recursive: true, force: true });
    }
  });
});
