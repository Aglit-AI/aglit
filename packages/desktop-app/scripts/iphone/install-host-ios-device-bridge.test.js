const assert = require('node:assert/strict');
const test = require('node:test');

const { buildTunneldLaunchDaemonPlist } = require('./install-host-ios-device-bridge');

test('builds a persistent root launch daemon for the loopback iOS tunnel', () => {
  const plist = buildTunneldLaunchDaemonPlist({
    label: 'ai.aglit.ios-tunneld',
    host: '127.0.0.1',
    port: '49151',
    protocol: 'tcp',
    executable: '/opt/aglit-ios-tools/venv/bin/pymobiledevice3',
    pathValue: '/opt/aglit-ios-tools/venv/bin:/usr/bin:/bin',
  });

  assert.match(plist, /<string>ai\.aglit\.ios-tunneld<\/string>/);
  assert.match(plist, /<string>\/opt\/aglit-ios-tools\/venv\/bin\/pymobiledevice3<\/string>/);
  assert.match(plist, /<string>127\.0\.0\.1<\/string>/);
  assert.match(plist, /<string>49151<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.doesNotMatch(plist, /daemonize/);
});

test('escapes launch daemon values before writing XML', () => {
  const plist = buildTunneldLaunchDaemonPlist({
    label: 'ai.aglit.ios-tunneld',
    host: 'host&name',
  });

  assert.match(plist, /<string>host&amp;name<\/string>/);
});
