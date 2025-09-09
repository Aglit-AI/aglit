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

    // Note: Stream routing is now primarily handled via EventSource/SSE
    // This router maintains compatibility for legacy stream handlers
    // The unified API service handles stream transport automatically
    console.log('🔄 [STREAM-ROUTER] Global handler set up for legacy compatibility');
    streamRouter.globalHandlerSet = true;
  },
};
