/// <reference types="jest" />

import type { HomePersonalization } from '@aglit-ai/types';

import {
  buildPersonalizedSuggestionRailItems,
  buildRandomSuggestionRailItems,
  buildSuggestionFeedBatch,
  type SampledLibraryPhoto,
} from './newChatSuggestions';

describe('newChatSuggestions', () => {
  afterEach(() => {
    jest.restoreAllMocks();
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
      enableAutopilot: true,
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
      enableAutopilot: true,
      targetAgentId: 'myra-personalization',
      photo: photos[0],
    });
    expect(selections[0].message).toContain(
      'After the final image is generated, immediately add that finished result to my app backgrounds.'
    );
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
