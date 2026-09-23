import 'reflect-metadata';
jest.mock('../../../utils/open-native-terminal', () => ({ openNativeTerminalWindow: jest.fn() }));
jest.mock('../../agent/agent-management-service', () => ({ AgentManagementService: class {} }));
jest.mock('../container-service', () => ({ ContainerBackendManager: class {} }));
jest.mock('../session-manager', () => ({ SessionManager: class {} }));
jest.mock('../warm-session-manager', () => ({ WarmSessionManager: class {} }));
jest.mock('./terminal-security-service', () => ({ TerminalSecurityService: class {} }));
import { TerminalService } from './terminal-automation-service';

describe('PTY stream fidelity', () => {
  it('preserves split command echoes and matching output bytes without guessing duplicates', () => {
    const service = Object.create(TerminalService.prototype) as any;
    service.notifyRawStreamSubscribers = jest.fn();
    service.appendToBacklog = jest.fn(() => 1);
    service.broadcastToSubscribers = jest.fn();
    service.processPtyDataForCommandState = jest.fn();
    let receive!: (chunk: string) => void;
    const pty = {
      onData: (handler: typeof receive) => {
        receive = handler;
      },
      onExit: jest.fn(),
    };
    const session = { windowId: 'owned-terminal', pendingCommandEcho: 'printf proof' };
    service.attachPtyToSession(session, pty);
    const chunks = ['p', '\b', 'printf ', 'proof\r\n', 'p', 'output ends in p'];
    for (const chunk of chunks) receive(chunk);
    expect(service.notifyRawStreamSubscribers.mock.calls.map((call: any[]) => call[1])).toEqual(
      chunks
    );
    expect(service.broadcastToSubscribers.mock.calls.map((call: any[]) => call[4])).toEqual(chunks);
  });
});

describe('idle PTY reclamation', () => {
  const old = () => new Date(Date.now() - 31 * 60_000);
  const make = (id: string, extra = {}) => ({
    windowId: id,
    executionMode: 'unrestricted',
    pty: { pid: Number(id) },
    pendingOperations: 0,
    lastActivity: old(),
    ...extra,
  });
  it('releases unused shells but preserves jobs, active tools and viewers', async () => {
    const service = Object.create(TerminalService.prototype) as any;
    const sessions = [
      make('10'),
      make('11'),
      make('12', { pendingOperations: 1 }),
      make('13', { streamSubscribers: new Map([['viewer', () => {}]]) }),
      make('14', { lastViewTimestamp: new Date() }),
      make('15', { alternateScreenActive: true }),
      make('16', { lastActivity: new Date() }),
    ];
    service.sessions = new Map(sessions.map(s => [s.windowId, s]));
    service.readProcessParents = jest.fn(async () => new Set([11]));
    service.closeTerminal = jest.fn();
    await service.releaseIdleTerminals();
    expect(service.closeTerminal.mock.calls).toEqual([['10']]);
  });
  it('rechecks use after process inspection and fails closed when inspection fails', async () => {
    const service = Object.create(TerminalService.prototype) as any;
    const session = make('10');
    service.sessions = new Map([['10', session]]);
    service.closeTerminal = jest.fn();
    service.readProcessParents = jest.fn(async () => {
      session.lastActivity = new Date();
      return new Set();
    });
    await service.releaseIdleTerminals();
    expect(service.closeTerminal).not.toHaveBeenCalled();
    session.lastActivity = old();
    service.readProcessParents = jest.fn(async () => {
      throw new Error('ps unavailable');
    });
    await expect(service.releaseIdleTerminals()).rejects.toThrow('ps unavailable');
    expect(service.closeTerminal).not.toHaveBeenCalled();
    expect(service.idleTerminalCleanupRunning).toBe(false);
  });
});
