/// <reference types="jest" />
/** @jest-environment node */

import type { CallToolResult } from '@aglit-ai/types';
import { PermissionManager } from '../../../../../utils/permission-manager';
import { PhotosTool } from './photos-tool';

describe('PhotosTool permission recovery', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const buildNoPhotosResult = (): CallToolResult => ({
    isError: false,
    content: [
      {
        type: 'text',
        text: 'No random photos found for thumbnail sampling.',
      },
    ],
    _meta: {
      result: {
        photos: [],
        success: true,
      },
    },
  });

  it('requests Photos permission when result is empty and status is not-determined', async () => {
    const tool = new PhotosTool();
    const result = buildNoPhotosResult();
    const getStatusSpy = jest
      .spyOn(PermissionManager, 'getPhotosLibraryStatus')
      .mockResolvedValue('not-determined');
    const requestSpy = jest
      .spyOn(PermissionManager, 'requestPhotosLibraryPermission')
      .mockResolvedValue({
        success: true,
        status: 'granted',
      });

    await (tool as any).maybeRequestPhotosPermissionOnFailure({
      action: 'get_random_photos_thumbnails',
      result,
    });

    expect(getStatusSpy).toHaveBeenCalledTimes(1);
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(requestSpy).toHaveBeenCalledWith({ triggerAccess: true });
  });

  it('does not request Photos permission when status is already granted', async () => {
    const tool = new PhotosTool();
    const result = buildNoPhotosResult();
    const getStatusSpy = jest
      .spyOn(PermissionManager, 'getPhotosLibraryStatus')
      .mockResolvedValue('granted');
    const requestSpy = jest.spyOn(PermissionManager, 'requestPhotosLibraryPermission');

    await (tool as any).maybeRequestPhotosPermissionOnFailure({
      action: 'get_random_photos_thumbnails',
      result,
    });

    expect(getStatusSpy).toHaveBeenCalledTimes(1);
    expect(requestSpy).not.toHaveBeenCalled();
  });
});
