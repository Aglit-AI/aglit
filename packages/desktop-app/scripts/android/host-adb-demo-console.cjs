'use strict';

// Older clients request the emulator's name through a local console socket.
// Provide only the exact read-only identity over the enrolled VM's SSH forward.
const { createServer } = require('node:net');
const { execFile } = require('node:child_process');
const { realpathSync } = require('node:fs');

const [adb, serverPort, emulatorSerial, expectedAvd, listenPort] = process.argv.slice(2);
const loopback = '127.0.0.1';
const port = value => /^[0-9]{1,5}$/.test(value ?? '') && Number(value) > 0 && Number(value) <= 65535;
if (!adb?.startsWith('/') || !port(serverPort) || !port(listenPort) ||
    !/^emulator-[0-9]{4,5}$/.test(emulatorSerial ?? '') ||
    !/^[A-Za-z0-9._-]{1,128}$/.test(expectedAvd ?? '')) {
  throw Error('Configure the absolute ADB binary and dedicated emulator identity');
}
const executable = realpathSync(adb);
const adbArgs = ['-H', loopback, '-P', serverPort, '-s', emulatorSerial];
const commands = ['avd name\nquit\n', 'avd name\r\nquit\r\n'];

const server = createServer(socket => {
  let buffer = '';
  socket.setTimeout(7000, () => socket.destroy());
  socket.on('error', () => {});
  socket.setEncoding('utf8');
  socket.write('OK\r\n');
  socket.on('data', chunk => {
    buffer += chunk;
    if (!commands.some(command => command.startsWith(buffer))) {
      socket.end('KO: Only avd name is available\r\n');
      return;
    }
    if (!commands.includes(buffer)) return;
    socket.pause();
    execFile(executable, [...adbArgs, 'shell', 'getprop', 'ro.boot.qemu.avd_name'],
      { timeout: 4000, maxBuffer: 1024 }, (error, stdout) => {
        if (socket.destroyed) return;
        const name = stdout?.trim();
        if (error || name !== expectedAvd) {
          socket.end('KO: The original emulator is unavailable\r\n');
          return;
        }
        socket.end('OK\r\n' + name + '\r\nOK\r\n');
      });
  });
});
server.maxConnections = 8;
server.listen(Number(listenPort), loopback);
