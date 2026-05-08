import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  buildPersonalizedChatLandingSuggestionItems,
  buildRandomChatLandingSuggestionItems,
  mergeChatLandingSuggestionStreams,
} from './chatLandingSuggestions';

const mergePhotoPools = (previous, next) => {
  const merged = new Map();
  for (const photo of [...previous, ...next]) {
    const key =
      photo.filePath?.trim() || photo.assetUrl?.trim() || photo.originalPhotoAssetUrl?.trim() || '';
    if (!key || merged.has(key)) {
      continue;
    }
    merged.set(key, photo);
  }
  return Array.from(merged.values());
};
const buildPhotoSignature = photos =>
  photos
    .map(photo =>
      [
        photo.assetUrl ?? '',
        photo.thumbnailAssetUrl ?? '',
        photo.originalPhotoAssetUrl ?? '',
        photo.filePath ?? '',
        photo.prompt ?? '',
        photo.locationLabel ?? '',
      ].join('|')
    )
    .join('||');
const buildTaskSignature = taskItems =>
  taskItems
    .map(item =>
      [
        item.id,
        item.title,
        item.imageUrl ?? '',
        item.thumbUrl ?? '',
        item.description ?? '',
        item.isPersonalized === true ? '1' : '0',
      ].join('|')
    )
    .join('||');
const buildPersonalizationSignature = personalization => {
  if (!personalization) {
    return '';
  }
  const backgroundSignature = (personalization.backgrounds ?? [])
    .map(item =>
      [
        item.assetUrl ?? '',
        item.thumbnailAssetUrl ?? '',
        item.originalPhotoAssetUrl ?? '',
        item.filePath ?? '',
        item.prompt ?? '',
        item.locationLabel ?? '',
      ].join('|')
    )
    .join('||');
  const musicSignature = (personalization.music ?? [])
    .map(item =>
      [
        item.assetUrl ?? '',
        item.filePath ?? '',
        item.albumArtAssetUrl ?? '',
        item.albumArtUrl ?? '',
        item.title ?? '',
        item.prompt ?? '',
      ].join('|')
    )
    .join('||');
  return `${backgroundSignature}###${musicSignature}`;
};
export const useChatLandingSuggestions = ({
  personalization,
  photos,
  taskItems,
  useWorkspaceTaskRailOnly,
  onSelectMessage,
  onRequestMorePhotos,
}) => {
  const [suggestionItems, setSuggestionItems] = useState([]);
  const suggestionBatchCounterRef = useRef(0);
  const appendingSuggestionBatchRef = useRef(false);
  const skipNextPhotoDrivenRefreshRef = useRef(false);
  const onSelectMessageRef = useRef(onSelectMessage);
  const onRequestMorePhotosRef = useRef(onRequestMorePhotos);
  const personalizationRef = useRef(personalization);
  const photosRef = useRef(photos);
  const lastMediaPersonalizationRef = useRef(personalization);
  const lastMediaPhotosRef = useRef(photos);
  const taskItemsRef = useRef(taskItems);
  const useWorkspaceTaskRailOnlyRef = useRef(useWorkspaceTaskRailOnly);
  const previousRefreshInputsRef = useRef({
    personalizationSignature: buildPersonalizationSignature(personalization),
    photosSignature: buildPhotoSignature(photos),
    taskItemsSignature: buildTaskSignature(taskItems),
    useWorkspaceTaskRailOnly,
  });
  const personalizationSignature = useMemo(
    () => buildPersonalizationSignature(personalization),
    [personalization]
  );
  const photosSignature = useMemo(() => buildPhotoSignature(photos), [photos]);
  const taskItemsSignature = useMemo(() => buildTaskSignature(taskItems), [taskItems]);
  useEffect(() => {
    onSelectMessageRef.current = onSelectMessage;
  }, [onSelectMessage]);
  useEffect(() => {
    onRequestMorePhotosRef.current = onRequestMorePhotos;
  }, [onRequestMorePhotos]);
  useEffect(() => {
    personalizationRef.current = personalization;
    const hasMedia =
      (personalization?.backgrounds?.length ?? 0) > 0 || (personalization?.music?.length ?? 0) > 0;
    if (hasMedia) {
      lastMediaPersonalizationRef.current = personalization;
    }
  }, [personalizationSignature, personalization]);
  useEffect(() => {
    photosRef.current = photos;
    if (photos.length > 0) {
      lastMediaPhotosRef.current = photos;
    }
  }, [photosSignature, photos]);
  useEffect(() => {
    taskItemsRef.current = taskItems;
  }, [taskItemsSignature, taskItems]);
  useEffect(() => {
    useWorkspaceTaskRailOnlyRef.current = useWorkspaceTaskRailOnly;
  }, [useWorkspaceTaskRailOnly]);
  const nextSuggestionBatchKey = useCallback(
    prefix => `${prefix}-${Date.now().toString(36)}-${suggestionBatchCounterRef.current++}`,
    []
  );
  const buildRandomBatch = useCallback(
    batchKey =>
      buildRandomChatLandingSuggestionItems(
        {
          photos: photosRef.current.length > 0 ? photosRef.current : lastMediaPhotosRef.current,
          taskItems: taskItemsRef.current,
        },
        selection => {
          onSelectMessageRef.current(selection.message);
        },
        batchKey
      ),
    []
  );
  const refreshSuggestions = useCallback(() => {
    const activePersonalization =
      personalizationRef.current &&
      ((personalizationRef.current.backgrounds?.length ?? 0) > 0 ||
        (personalizationRef.current.music?.length ?? 0) > 0)
        ? personalizationRef.current
        : lastMediaPersonalizationRef.current;
    const batchKey = nextSuggestionBatchKey('refresh');
    const personalizedItems = buildPersonalizedChatLandingSuggestionItems(
      {
        personalization: activePersonalization,
        taskItems: taskItemsRef.current,
      },
      selection => {
        onSelectMessageRef.current(selection.message);
      },
      `${batchKey}-personalized`
    );
    if (useWorkspaceTaskRailOnlyRef.current) {
      const workspaceTaskItems = taskItemsRef.current.map(item => ({
        ...item,
        variant: 'compact',
        thumbUrl: item.thumbUrl ?? item.imageUrl,
      }));
      setSuggestionItems(workspaceTaskItems);
      return;
    }
    const randomItems = buildRandomBatch(`${batchKey}-random`);
    const mergedItems = mergeChatLandingSuggestionStreams(personalizedItems, randomItems, 10);
    setSuggestionItems(mergedItems);
  }, [buildRandomBatch, nextSuggestionBatchKey]);
  useEffect(() => {
    const previousInputs = previousRefreshInputsRef.current;
    const onlyPhotosChanged =
      previousInputs.personalizationSignature === personalizationSignature &&
      previousInputs.taskItemsSignature === taskItemsSignature &&
      previousInputs.useWorkspaceTaskRailOnly === useWorkspaceTaskRailOnly &&
      previousInputs.photosSignature !== photosSignature;
    previousRefreshInputsRef.current = {
      personalizationSignature,
      photosSignature,
      taskItemsSignature,
      useWorkspaceTaskRailOnly,
    };
    if (skipNextPhotoDrivenRefreshRef.current && onlyPhotosChanged) {
      skipNextPhotoDrivenRefreshRef.current = false;
      return;
    }
    skipNextPhotoDrivenRefreshRef.current = false;
    refreshSuggestions();
  }, [
    personalizationSignature,
    photosSignature,
    refreshSuggestions,
    taskItemsSignature,
    useWorkspaceTaskRailOnly,
  ]);
  const appendSuggestionBatch = useCallback(async () => {
    if (useWorkspaceTaskRailOnly || appendingSuggestionBatchRef.current) {
      return;
    }
    appendingSuggestionBatchRef.current = true;
    try {
      const nextPhotos = (await onRequestMorePhotosRef.current?.()) ?? [];
      if (nextPhotos.length > 0) {
        skipNextPhotoDrivenRefreshRef.current = true;
        const mergedPhotos = mergePhotoPools(
          photosRef.current.length > 0 ? photosRef.current : lastMediaPhotosRef.current,
          nextPhotos
        );
        photosRef.current = mergedPhotos;
        lastMediaPhotosRef.current = mergedPhotos;
      } else {
        skipNextPhotoDrivenRefreshRef.current = false;
      }
    } catch (error) {
      skipNextPhotoDrivenRefreshRef.current = false;
      console.warn('[mobile chat landing] Failed to extend device photo pool', error);
    }
    requestAnimationFrame(() => {
      try {
        const nextBatch = buildRandomBatch(nextSuggestionBatchKey('append'));
        if (nextBatch.length === 0) {
          return;
        }
        setSuggestionItems(previous => [...previous, ...nextBatch]);
      } finally {
        appendingSuggestionBatchRef.current = false;
      }
    });
  }, [buildRandomBatch, nextSuggestionBatchKey, useWorkspaceTaskRailOnly]);
  return {
    suggestionItems,
    appendSuggestionBatch,
    refreshSuggestions,
  };
};
