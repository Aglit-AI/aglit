/// <reference types="jest" />

import type { HomePersonalization } from '@aglit-ai/types';

import {
  buildPersonalizedSuggestionRailItems,
  buildRandomSuggestionRailItems,
  buildSuggestionFeedBatch,
  sampleLibraryPhotos,
  type SampledLibraryPhoto,
} from './newChatSuggestions';
import { executeTool } from '@/hooks/useToolsAPI';

jest.mock('@/hooks/useToolsAPI', () => ({
  executeTool: jest.fn(),
}));

describe('newChatSuggestions', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    (executeTool as jest.Mock).mockReset();
  });

  it('samples photo suggestions through p1_photos get_random_photos', async () => {
    (executeTool as jest.Mock).mockResolvedValue({
      success: true,
      data: {
        photos: [
          {
            filePath: 'C:\\photos\\city.jpg',
            assetUrl: 'data:image/jpeg;base64,AAA',
            caption: 'City skyline',
            locationLabel: 'Seattle',
          },
        ],
      },
    });

    const sampled = await sampleLibraryPhotos(3);

    expect(executeTool).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'p1_photos',
        args: {
          action: 'get_random_photos',
          limit: 3,
          thumbnails: true,
          include_asset_url: true,
          asset_mode: 'thumbnail',
          discovery_max_directories: 180,
          discovery_max_candidates: 96,
        },
      })
    );
    expect(sampled).toEqual([
      {
        filePath: 'C:\\photos\\city.jpg',
        assetUrl: 'data:image/jpeg;base64,AAA',
        fallbackAssetUrl: 'file:///C:/photos/city.jpg',
        caption: 'City skyline',
        locationLabel: 'Seattle',
      },
    ]);
  });

  it('keeps photo suggestions when prod-shaped records omit assetUrl', async () => {
    (executeTool as jest.Mock).mockResolvedValue({
      success: true,
      data: {
        result: {
          data: {
            photos: [
              {
                file_path: 'C:\\photos\\forest.jpg',
                location_label: 'Olympic National Park',
                caption: 'Misty trees',
              },
            ],
          },
        },
      },
    });

    const sampled = await sampleLibraryPhotos(2);

    expect(sampled).toEqual([
      {
        filePath: 'C:\\photos\\forest.jpg',
        assetUrl: 'file:///C:/photos/forest.jpg',
        locationLabel: 'Olympic National Park',
        caption: 'Misty trees',
      },
    ]);
  });

  it('launches personalized background cards with a Myra remix prompt and attached source image', () => {
    const selections: any[] = [];
    const personalization: HomePersonalization = {
      backgrounds: [
        {
          assetUrl: 'https://cdn.aglit.ai/background-final.png',
          originalPhotoAssetUrl: 'https://cdn.aglit.ai/source-photo.png',
          originalPhotoFilePath: 'C:\\photos\\source-photo.png',
          filePath: 'C:\\photos\\background-final.png',
          prompt: 'Cinematic rainy skyline portrait',
          locationLabel: 'Seattle',
          mediaType: 'image',
          provider: 'chatgpt',
        } as any,
      ],
    } as HomePersonalization;

    const items = buildPersonalizedSuggestionRailItems(
      {
        personalization,
        taskItems: [],
      },
      selection => selections.push(selection),
      'test-batch'
    );

    const backgroundItem = items.find(item => item.id.includes('personalized-background-0'));
    expect(backgroundItem).toBeDefined();

    backgroundItem?.onClick?.();

    expect(selections).toHaveLength(1);
    expect(selections[0]).toMatchObject({
      targetAgentId: 'myra-personalization',
      photo: {
        filePath: 'C:\\photos\\source-photo.png',
        assetUrl: 'https://cdn.aglit.ai/source-photo.png',
        locationLabel: 'Seattle',
      },
    });
    expect(selections[0].message).toContain(
      'Change this attached image to a new random art style.'
    );
    expect(selections[0].message).toContain(
      'After the final image is generated, immediately add that finished result to my app backgrounds.'
    );
  });

  it('keeps the original photo attached even when only originalPhotoFilePath is available', () => {
    const selections: any[] = [];
    const personalization: HomePersonalization = {
      backgrounds: [
        {
          assetUrl: '/session-assets/root-agent/home-personalization/home/background/final.png',
          filePath:
            '/Users/allen/Library/Application Support/Aglit AI (Dev)/agents/root-agent/sessions/home-personalization/home/background/final.png',
          originalPhotoFilePath:
            '/Users/allen/Pictures/Photo Library.photoslibrary/originals/photo-raw.jpg',
          prompt: 'Golden hour portrait',
          locationLabel: 'SF',
          mediaType: 'image',
          provider: 'chatgpt',
        } as any,
      ],
    } as HomePersonalization;

    const items = buildPersonalizedSuggestionRailItems(
      {
        personalization,
        taskItems: [],
      },
      selection => selections.push(selection),
      'test-batch'
    );

    const backgroundItem = items.find(item => item.id.includes('personalized-background-0'));
    expect(backgroundItem).toBeDefined();

    backgroundItem?.onClick?.();

    expect(selections).toHaveLength(1);
    expect(selections[0]).toMatchObject({
      targetAgentId: 'myra-personalization',
      photo: {
        filePath: '/Users/allen/Pictures/Photo Library.photoslibrary/originals/photo-raw.jpg',
        assetUrl: '/Users/allen/Pictures/Photo Library.photoslibrary/originals/photo-raw.jpg',
        fallbackAssetUrl:
          '/session-assets/root-agent/home-personalization/home/background/final.png',
        locationLabel: 'SF',
      },
    });
  });

  it('launches random image cards with the sampled photo attached for Myra', () => {
    const selections: any[] = [];
    const photos: SampledLibraryPhoto[] = [
      {
        filePath: 'C:\\photos\\beach.jpg',
        assetUrl: 'file:///C:/photos/beach.jpg',
        locationLabel: 'Santa Monica',
        caption: 'Sunset on the pier',
      },
    ];

    const items = buildRandomSuggestionRailItems(
      {
        photos,
        taskItems: [],
      },
      selection => selections.push(selection),
      'test-batch'
    );

    const imageItem = items.find(item => item.id.includes('random-image-'));
    expect(imageItem).toBeDefined();

    imageItem?.onClick?.();

    expect(selections).toHaveLength(1);
    expect(selections[0]).toMatchObject({
      targetAgentId: 'myra-personalization',
      photo: photos[0],
    });
    expect(selections[0].message).toContain(
      'After the final image is generated, immediately add that finished result to my app backgrounds.'
    );
  });

  it('samples personalized background cards from the non-hidden pool instead of always taking the first scored items', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);

    const personalization: HomePersonalization = {
      backgrounds: [
        {
          assetUrl: 'https://cdn.aglit.ai/background-1.png',
          filePath: 'C:\\photos\\background-1.png',
          prompt: 'One',
          mediaType: 'image',
          source: 'generated',
        },
        {
          assetUrl: 'https://cdn.aglit.ai/background-2.png',
          filePath: 'C:\\photos\\background-2.png',
          prompt: 'Two',
          mediaType: 'image',
          source: 'generated',
        },
        {
          assetUrl: 'https://cdn.aglit.ai/background-3.png',
          filePath: 'C:\\photos\\background-3.png',
          prompt: 'Three',
          mediaType: 'image',
          source: 'generated',
        },
        {
          assetUrl: 'https://cdn.aglit.ai/background-4.png',
          filePath: 'C:\\photos\\background-4.png',
          prompt: 'Four',
          mediaType: 'image',
          source: 'generated',
        },
        {
          assetUrl: 'https://cdn.aglit.ai/background-5.png',
          filePath: 'C:\\photos\\background-5.png',
          prompt: 'Five',
          mediaType: 'image',
          source: 'generated',
        },
      ] as any,
    } as HomePersonalization;

    const items = buildPersonalizedSuggestionRailItems(
      {
        personalization,
        taskItems: [],
      },
      () => {},
      'test-batch'
    );

    const backgroundTitles = items
      .filter(item => item.id.includes('personalized-background-'))
      .map(item => item.title);

    expect(backgroundTitles).toContain('Five');
    expect(backgroundTitles).not.toContain('One');
  });

  it('injects personalized task cards into the suggestion feed and launches them with their title', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);

    const selections: any[] = [];
    const taskTitle = 'Brief me on my latest personalized news';
    const items = buildSuggestionFeedBatch(
      {
        batchKey: 'test-batch',
        personalization: null,
        photos: [
          {
            filePath: 'C:\\photos\\city.jpg',
            assetUrl: 'file:///C:/photos/city.jpg',
            caption: 'City skyline',
          },
          {
            filePath: 'C:\\photos\\forest.jpg',
            assetUrl: 'file:///C:/photos/forest.jpg',
            caption: 'Forest trail',
          },
          {
            filePath: 'C:\\photos\\desert.jpg',
            assetUrl: 'file:///C:/photos/desert.jpg',
            caption: 'Desert road',
          },
        ],
        taskItems: [
          {
            id: 'personalized-task-1',
            title: taskTitle,
            variant: 'default',
            isPersonalized: true,
          } as any,
        ],
      },
      selection => selections.push(selection)
    );

    const personalizedTask = items.find(item => item.title === taskTitle);
    expect(personalizedTask).toBeDefined();

    personalizedTask?.onClick?.();

    expect(selections).toHaveLength(1);
    expect(selections[0]).toEqual({
      message: taskTitle,
      enableAutopilot: false,
    });
  });

  it('does not surface personalized tasks in the random suggestion bucket', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);

    const personalizedTitle = 'Resume my personalized dashboard review';
    const items = buildRandomSuggestionRailItems(
      {
        photos: [
          {
            filePath: 'C:\\photos\\city.jpg',
            assetUrl: 'file:///C:/photos/city.jpg',
            caption: 'City skyline',
          },
        ],
        taskItems: [
          {
            id: 'personalized-task-1',
            title: personalizedTitle,
            variant: 'default',
            isPersonalized: true,
          } as any,
        ],
      },
      () => {},
      'test-batch'
    );

    expect(items.some(item => item.title === personalizedTitle)).toBe(false);
  });

  it('shows a personalized task only once per mixed suggestion batch', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);

    const personalizedTitle = 'Resume my personalized dashboard review';
    const items = buildSuggestionFeedBatch(
      {
        batchKey: 'test-batch',
        personalization: null,
        photos: [
          {
            filePath: 'C:\\photos\\city.jpg',
            assetUrl: 'file:///C:/photos/city.jpg',
            caption: 'City skyline',
          },
          {
            filePath: 'C:\\photos\\forest.jpg',
            assetUrl: 'file:///C:/photos/forest.jpg',
            caption: 'Forest trail',
          },
        ],
        taskItems: [
          {
            id: 'personalized-task-1',
            title: personalizedTitle,
            variant: 'default',
            isPersonalized: true,
          } as any,
        ],
      },
      () => {}
    );

    expect(items.filter(item => item.title === personalizedTitle)).toHaveLength(1);
  });
});
