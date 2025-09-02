// Global stream router to handle multiple concurrent streams
export const streamRouter = {
  handlers: new Map<string, any>(),
  globalHandlerSet: false,

  addHandler: (streamId: string, handler: any) => {
    streamRouter.handlers.set(streamId, handler);
    if (!streamRouter.globalHandlerSet) {
      streamRouter.setupGlobalHandler();
    }
  },

  removeHandler: (streamId: string) => {
    streamRouter.handlers.delete(streamId);
  },

  setupGlobalHandler: () => {
    const globalHandler = (data: any) => {
      console.log('🔄 [STREAM-ROUTER] Received stream data:', {
        hasText: !!data.text,
        done: data.done,
        activeHandlers: streamRouter.handlers.size,
      });

      // Route stream data to all active handlers
      streamRouter.handlers.forEach((handler, streamId) => {
        try {
          handler(data);
        } catch (error) {
          console.error('🔄 [STREAM-ROUTER] Handler error for', streamId, ':', error);
        }
      });
    };

    try {
      if (window.electronAPI?.onChatStream) {
        window.electronAPI.onChatStream(globalHandler);
        streamRouter.globalHandlerSet = true;
        console.log('🔄 [STREAM-ROUTER] Global stream handler registered successfully');
      } else {
        console.warn('🔄 [STREAM-ROUTER] electronAPI.onChatStream not available');
      }
    } catch (error) {
      console.error('🔄 [STREAM-ROUTER] Failed to register global handler:', error);
    }
  },
};
