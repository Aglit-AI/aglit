import { EventEmitter } from 'events';

interface QueuedRequest {
  id: string;
  request: () => Promise<any>;
  resolve: (value: any) => void;
  reject: (error: any) => void;
  timestamp: number;
  chatId?: string;
}

export class AIRequestQueue extends EventEmitter {
  private queue: QueuedRequest[] = [];
  private processing = false;
  private maxConcurrent = 1; // Only allow one AI request at a time
  private activeRequests = new Map<string, QueuedRequest>();
  private requestTimeout = 30000; // 30 second timeout per request

  constructor() {
    super();

    // Clean up timed out requests every 30 seconds
    setInterval(() => {
      this.cleanupTimedOutRequests();
    }, 30000);
  }

  async enqueue<T>(request: () => Promise<T>, options?: { chatId?: string }): Promise<T> {
    return new Promise((resolve, reject) => {
      const requestId = this.generateRequestId();

      const queuedRequest: QueuedRequest = {
        id: requestId,
        request,
        resolve,
        reject,
        timestamp: Date.now(),
        chatId: options?.chatId,
      };

      this.queue.push(queuedRequest);

      console.log(
        `🔄 [AI-QUEUE] Queued request ${requestId} for chat ${options?.chatId || 'unknown'}. Queue size: ${this.queue.length}`
      );

      // Start processing if not already processing
      this.processQueue();
    });
  }

  private async processQueue(): Promise<void> {
    if (this.processing || this.queue.length === 0) {
      return;
    }

    // Check if we're at max concurrent requests
    if (this.activeRequests.size >= this.maxConcurrent) {
      console.log(
        `🔄 [AI-QUEUE] Max concurrent requests reached (${this.maxConcurrent}), waiting...`
      );
      return;
    }

    this.processing = true;

    const request = this.queue.shift();
    if (!request) {
      this.processing = false;
      return;
    }

    console.log(
      `🚀 [AI-QUEUE] Processing request ${request.id} for chat ${request.chatId || 'unknown'}. Queue size: ${this.queue.length}`
    );

    // Add to active requests
    this.activeRequests.set(request.id, request);

    try {
      // Set a timeout for the request
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => {
          reject(new Error(`Request ${request.id} timed out after ${this.requestTimeout}ms`));
        }, this.requestTimeout);
      });

      // Race between the actual request and timeout
      const result = await Promise.race([request.request(), timeoutPromise]);

      console.log(
        `✅ [AI-QUEUE] Completed request ${request.id} for chat ${request.chatId || 'unknown'}`
      );
      request.resolve(result);
    } catch (error) {
      console.error(
        `❌ [AI-QUEUE] Failed request ${request.id} for chat ${request.chatId || 'unknown'}:`,
        error
      );
      request.reject(error);
    } finally {
      // Remove from active requests
      this.activeRequests.delete(request.id);
      this.processing = false;

      // Continue processing the queue
      setImmediate(() => this.processQueue());
    }
  }

  private cleanupTimedOutRequests(): void {
    const now = Date.now();
    const timeout = this.requestTimeout * 2; // Give extra buffer for cleanup

    // Clean up old requests from the queue
    const initialQueueSize = this.queue.length;
    this.queue = this.queue.filter(request => {
      const isTimedOut = now - request.timestamp > timeout;
      if (isTimedOut) {
        console.warn(`🧹 [AI-QUEUE] Removing timed out queued request ${request.id}`);
        request.reject(new Error(`Request ${request.id} was removed from queue due to timeout`));
      }
      return !isTimedOut;
    });

    if (this.queue.length !== initialQueueSize) {
      console.log(
        `🧹 [AI-QUEUE] Cleaned up ${initialQueueSize - this.queue.length} timed out queued requests`
      );
    }

    // Clean up old active requests (shouldn't happen, but safety net)
    for (const [requestId, request] of this.activeRequests.entries()) {
      if (now - request.timestamp > timeout) {
        console.warn(`🧹 [AI-QUEUE] Removing timed out active request ${requestId}`);
        request.reject(new Error(`Active request ${requestId} timed out`));
        this.activeRequests.delete(requestId);
      }
    }
  }

  private generateRequestId(): string {
    return `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  // Debugging methods
  getQueueStatus(): {
    queueSize: number;
    activeRequests: number;
    processing: boolean;
    requests: Array<{ id: string; chatId?: string; age: number }>;
  } {
    const now = Date.now();
    return {
      queueSize: this.queue.length,
      activeRequests: this.activeRequests.size,
      processing: this.processing,
      requests: [
        ...this.queue.map(req => ({
          id: req.id,
          chatId: req.chatId,
          age: now - req.timestamp,
        })),
        ...Array.from(this.activeRequests.values()).map(req => ({
          id: req.id,
          chatId: req.chatId,
          age: now - req.timestamp,
        })),
      ],
    };
  }

  // Force clear the queue (emergency use)
  clearQueue(): number {
    const cleared = this.queue.length;
    this.queue.forEach(request => {
      request.reject(new Error('Queue was manually cleared'));
    });
    this.queue = [];
    console.log(`🧹 [AI-QUEUE] Manually cleared ${cleared} requests from queue`);
    return cleared;
  }
}

// Global singleton instance
export const aiRequestQueue = new AIRequestQueue();
