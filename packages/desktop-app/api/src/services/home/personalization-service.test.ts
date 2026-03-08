/// <reference types="jest" />

import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { HOME_PERSONALIZATION_SESSION_ID } from '@aglit-ai/types';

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

  it('drops weak personalization entries and sanitizes generic music titles on read', async () => {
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
          prompt: 'Dreamy neon portrait from my camera roll',
          source: 'photo_edit',
        },
      ],
      music: [
        {
          filePath: 'C:\\tmp\\gift-track.m4a',
          assetUrl: '/session-assets/root-agent/home-personalization/home/music/gift-track.m4a',
          provider: 'suno',
          title: 'Late Night Debugger',
          albumArtAssetUrl:
            '/session-assets/root-agent/home-personalization/home/music/album-art/gift-track.png',
        },
      ],
    });
  });
});
