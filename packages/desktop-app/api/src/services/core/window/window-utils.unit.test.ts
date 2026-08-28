import { windowMatchesAppFilter, windowMatchesId } from './window-utils';

describe('windowMatchesAppFilter', () => {
  it('matches cmd.exe by executable path even when FileDescription omits cmd', () => {
    const window = {
      appId: 'C:\\Windows\\system32\\cmd.exe',
      appName: 'Windows Command Processor',
      title: 'C:\\Windows\\system32\\cmd.exe',
    };

    expect(
      windowMatchesAppFilter(window, {
        appId: 'C:\\Windows\\system32\\cmd.exe',
        appName: 'cmd',
      })
    ).toBe(true);
    expect(windowMatchesAppFilter(window, { appName: 'cmd' })).toBe(true);
    expect(windowMatchesAppFilter(window, { appId: 'cmd.exe' })).toBe(true);
  });

  it('matches PowerShell by basename when the listed appId is a full path', () => {
    const window = {
      appId: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      appName: 'Windows PowerShell',
      title: 'Administrator: C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    };

    expect(
      windowMatchesAppFilter(window, {
        appId: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        appName: 'powershell',
      })
    ).toBe(true);
  });

  it('does not require both appId and appName to match', () => {
    const window = {
      appId: 'C:\\Windows\\system32\\cmd.exe',
      appName: 'Windows Command Processor',
      title: 'Command Prompt',
    };

    expect(
      windowMatchesAppFilter(window, {
        appId: 'C:\\Windows\\system32\\notepad.exe',
        appName: 'cmd',
      })
    ).toBe(true);
  });
});

describe('windowMatchesId', () => {
  it('treats numeric hwnd strings as the same window identity', () => {
    expect(
      windowMatchesId(
        {
          id: '524360',
          appId: 'cmd.exe',
          appName: 'cmd',
          title: 'cmd',
          ownerName: 'cmd',
          isOnScreen: true,
        },
        {
          raw: '524360',
          numeric: 524360,
        }
      )
    ).toBe(true);
  });
});
