export const sessionEventsManager = {
  connect: jest.fn(),
  disconnect: jest.fn(),
  ensureConnected: jest.fn(),
  subscribe: jest.fn(() => jest.fn()),
  subscribeToSession: jest.fn(() => jest.fn()),
  unsubscribeFromSession: jest.fn(),
  getConnectionState: jest.fn(() => 'disconnected'),
  forceRefresh: jest.fn(),
};
