import type { ChatStreamEvent, CreateChatRequest } from '../generated/provider-spi/models/index';

export type ProviderSpiContext = {
  /**
   * Optional logger for provider runtime implementations.
   */
  log?: (...args: unknown[]) => void;
};

/**
 * Base class for Provider SPI implementations.
 * Implementations should yield ChatStreamEvent objects as they stream responses.
 */
export abstract class ProviderSpiBase {
  abstract createChat(
    request: CreateChatRequest,
    context?: ProviderSpiContext
  ): AsyncIterable<ChatStreamEvent> | Promise<AsyncIterable<ChatStreamEvent>>;
}
