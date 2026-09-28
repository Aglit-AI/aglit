import { resolveBrowserStateElement, saveBrowserState } from './browser-state-store';

const createState = (name: string) => saveBrowserState({
  agentId: 'agent-1', sessionId: 'session-1', tabId: 42,
  windowId: 'window-1', url: 'https://example.com/',
  elements: [{ role: 'button', name, selector: 'button#submit' }],
});

describe('browser state element IDs', () => {
  it('routes an ID to the exact session and tab without exposing the selector in the ID', () => {
    const [element] = createState('Submit');
    expect(element.id).not.toContain('button#submit');
    expect(resolveBrowserStateElement(element.id, 'agent-1', 'session-1')).toMatchObject({
      tabId: 42, windowId: 'window-1',
      element: { role: 'button', name: 'Submit', selector: 'button#submit' },
    });
    expect(() => resolveBrowserStateElement(element.id, 'agent-2', 'session-1')).toThrow();
    expect(() => resolveBrowserStateElement(element.id, 'agent-1', 'session-2')).toThrow();
  });

  it('invalidates IDs when the tab is read again', () => {
    const [oldElement] = createState('Old');
    const [newElement] = createState('New');
    expect(() => resolveBrowserStateElement(oldElement.id, 'agent-1', 'session-1')).toThrow(
      'Run get_state again'
    );
    expect(resolveBrowserStateElement(newElement.id, 'agent-1', 'session-1').element.name)
      .toBe('New');
  });
});
