import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

jest.mock('@xterm/xterm/css/xterm.css', () => ({}));

const webglAddonConstructor = jest.fn();
jest.mock('@xterm/addon-webgl', () => {
  return {
    WebglAddon: function WebglAddonMock() {
      webglAddonConstructor();
      return {
        dispose: jest.fn(),
        onContextLoss: jest.fn(() => ({ dispose: jest.fn() })),
      };
    },
  };
});

jest.mock('@xterm/addon-unicode11', () => {
  return {
    Unicode11Addon: function Unicode11AddonMock() {
      return {};
    },
  };
});

jest.mock('@xterm/addon-fit', () => {
  return {
    FitAddon: function FitAddonMock() {
      return { fit: jest.fn() };
    },
  };
});

jest.mock('@xterm/xterm', () => {
  class TerminalMock {
    public options: any = {};
    public rows = 30;
    public cols = 80;
    public unicode = { activeVersion: '11' };
    public buffer = { active: { length: 100 } };

    loadAddon = jest.fn();
    open = jest.fn();
    write = jest.fn();
    reset = jest.fn();
    scrollToBottom = jest.fn();
    focus = jest.fn();
    dispose = jest.fn();
    onScroll = jest.fn(() => ({ dispose: jest.fn() }));
    onData = jest.fn(() => ({ dispose: jest.fn() }));
  }

  return { Terminal: TerminalMock };
});

import { TerminalStreamView } from './TerminalStreamView';

describe('TerminalStreamView', () => {
  beforeEach(() => {
    webglAddonConstructor.mockClear();
  });

  it('does not initialize WebGL in compact variant (preview stability)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<TerminalStreamView content={'hello'} variant="compact" showHeader={false} />);
    });

    expect(webglAddonConstructor).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('initializes WebGL in full variant (performance)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<TerminalStreamView content={'hello'} variant="full" showHeader={false} />);
    });

    expect(webglAddonConstructor).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});
