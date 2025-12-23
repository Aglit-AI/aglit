import type { ChatStreamEvent, CreateChatRequest } from '../generated/provider-spi/models/index';

export interface ProviderSpi {
  createChat(request: CreateChatRequest): AsyncIterable<ChatStreamEvent>;
}
