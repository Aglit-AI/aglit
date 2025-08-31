import { useState, useEffect, useCallback } from 'react';
import { useChatRouter } from '../router/chat-router';
import { ModelStatus } from '../router/chat-router';

export function useModelValidation(modelId: string) {
  const chatRouter = useChatRouter();
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isValid, setIsValid] = useState(false);
  const [needsDownload, setNeedsDownload] = useState(false);

  const checkStatus = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      
      const validation = await chatRouter.validateModelForUse(modelId);
      setStatus(validation.status);
      setIsValid(validation.isValid);
      setNeedsDownload(validation.needsDownload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to validate model');
      setIsValid(false);
      setNeedsDownload(false);
    } finally {
      setIsLoading(false);
    }
  }, [chatRouter, modelId]);

  const downloadModel = useCallback(async () => {
    try {
      setError(null);
      await chatRouter.downloadModel(modelId);
      // Recheck status after download
      await checkStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    }
  }, [chatRouter, modelId, checkStatus]);

  useEffect(() => {
    if (modelId) {
      checkStatus();
    }
  }, [modelId, checkStatus]);

  return {
    status,
    isLoading,
    error,
    isValid,
    needsDownload,
    checkStatus,
    downloadModel
  };
}
