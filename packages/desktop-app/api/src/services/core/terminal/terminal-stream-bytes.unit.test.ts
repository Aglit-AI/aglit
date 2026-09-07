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
      onData: (handler: typeof receive) => { receive = handler; },
      onExit: jest.fn(),
    };
    const session = { windowId: 'owned-terminal', pendingCommandEcho: 'printf proof' };
    service.attachPtyToSession(session, pty);
    const chunks = ['p', '\b', 'printf ', 'proof\r\n', 'p', 'output ends in p'];
    for (const chunk of chunks) receive(chunk);
    expect(service.notifyRawStreamSubscribers.mock.calls.map((call: any[]) => call[1])).toEqual(chunks);
    expect(service.broadcastToSubscribers.mock.calls.map((call: any[]) => call[4])).toEqual(chunks);
  });
});
