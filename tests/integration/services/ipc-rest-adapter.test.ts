import { IPCRestAdapter, createCommonIPCHandlers } from '../../../electron/adapters/ipc-rest-adapter';

// Mock electron
jest.mock('electron', () => ({
  ipcMain: {
    handle: jest.fn(),
  },
}));

// Mock express
const mockRouter = {
  stack: [],
};

describe('IPCRestAdapter', () => {
  let adapter: IPCRestAdapter;
  let mockIpcMain: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockIpcMain = require('electron').ipcMain;
    adapter = new IPCRestAdapter(mockRouter as any, 'http://localhost:8080');
  });

  describe('createIPCHandler', () => {
    it('should create a regular IPC handler', () => {
      adapter.createIPCHandler('testChannel', 'GET', '/test/path');
      
      expect(mockIpcMain.handle).toHaveBeenCalledWith('testChannel', expect.any(Function));
    });

    it('should create a streaming IPC handler', () => {
      adapter.createIPCHandler('testChannel', 'GET', '/test/path', { streaming: true });
      
      expect(mockIpcMain.handle).toHaveBeenCalledWith('testChannel', expect.any(Function));
    });
  });

  describe('createHandlers', () => {
    it('should create multiple handlers from route mapping', () => {
      const routeMap = [
        { ipc: 'channel1', method: 'GET', path: '/path1' },
        { ipc: 'channel2', method: 'POST', path: '/path2' },
      ];

      adapter.createHandlers(routeMap);
      
      expect(mockIpcMain.handle).toHaveBeenCalledTimes(2);
      expect(mockIpcMain.handle).toHaveBeenCalledWith('channel1', expect.any(Function));
      expect(mockIpcMain.handle).toHaveBeenCalledWith('channel2', expect.any(Function));
    });
  });
});

describe('createCommonIPCHandlers', () => {
  let mockIpcMain: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockIpcMain = require('electron').ipcMain;
  });

  it('should create common IPC handlers with correct routes', () => {
    createCommonIPCHandlers(mockRouter as any, 'http://localhost:8080');
    
    // Check that all expected handlers were created
    const expectedChannels = [
      'sendChatMessage',
      'getChatModels', 
      'getChatHealth',
      'getAgentTools',
      'executeTool',
      'getUserTools',
      'getAgentToolsById',
      'executeAgentTool',
    ];

    expectedChannels.forEach(channel => {
      expect(mockIpcMain.handle).toHaveBeenCalledWith(channel, expect.any(Function));
    });
  });

  it('should create streaming handler for sendChatMessage', () => {
    createCommonIPCHandlers(mockRouter as any, 'http://localhost:8080');
    
    // Find the sendChatMessage handler call
    const sendChatMessageCall = mockIpcMain.handle.mock.calls.find(
      (call: any) => call[0] === 'sendChatMessage'
    );
    
    expect(sendChatMessageCall).toBeDefined();
  });
});
